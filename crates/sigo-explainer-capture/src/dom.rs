//! Minimal HTML DOM tree backed by `ego-tree` for `html5ever` parsing and serialization.

use std::borrow::Cow;
use std::cell::{Ref, RefCell};
use std::io;

use ego_tree::{NodeId, NodeRef, Tree};
use html5ever::interface::tree_builder::{ElementFlags, NodeOrText, QuirksMode, TreeSink};
use html5ever::serialize::{Serialize, SerializeOpts, Serializer, TraversalScope, serialize};
use html5ever::tendril::{StrTendril, TendrilSink};
use html5ever::{Attribute, ParseOpts, QualName, parse_document};

pub(crate) struct Document {
    pub(crate) tree: Tree<Node>,
}

pub(crate) enum Node {
    Document,
    Fragment,
    Doctype(String),
    Comment(String),
    Text(String),
    Element(Element),
    ProcessingInstruction { target: String, data: String },
}

pub(crate) struct Element {
    pub(crate) name: QualName,
    pub(crate) attrs: Vec<(QualName, String)>,
    mathml_annotation_xml_integration_point: bool,
}

impl Element {
    pub(crate) fn name(&self) -> &str {
        self.name.local.as_ref()
    }

    pub(crate) fn attr(&self, name: &str) -> Option<&str> {
        self.attrs
            .iter()
            .find(|(attr_name, _)| attr_name.ns.is_empty() && &*attr_name.local == name)
            .map(|(_, value)| value.as_str())
    }
}

impl Node {
    pub(crate) fn as_element(&self) -> Option<&Element> {
        match self {
            Self::Element(element) => Some(element),
            _ => None,
        }
    }

    pub(crate) fn as_text(&self) -> Option<&str> {
        match self {
            Self::Text(text) => Some(text.as_str()),
            _ => None,
        }
    }
}

impl Document {
    pub(crate) fn parse(html: &str) -> Self {
        let mut options = ParseOpts::default();
        options.tree_builder.scripting_enabled = false;
        parse_document(DomSink::new(), options).one(html)
    }

    pub(crate) fn to_html(&self) -> io::Result<String> {
        let opts = SerializeOpts {
            scripting_enabled: false,
            traversal_scope: TraversalScope::IncludeNode,
            create_missing_parent: false,
        };
        let mut buf = Vec::new();
        serialize(&mut buf, self, opts)?;
        String::from_utf8(buf).map_err(io::Error::other)
    }
}

impl Serialize for Document {
    fn serialize<S>(&self, serializer: &mut S, traversal_scope: TraversalScope) -> io::Result<()>
    where
        S: Serializer,
    {
        enum Step<'a> {
            Open(NodeRef<'a, Node>, TraversalScope),
            Close(QualName),
        }

        let mut stack = vec![Step::Open(self.tree.root(), traversal_scope)];
        while let Some(step) = stack.pop() {
            match step {
                Step::Close(name) => serializer.end_elem(name)?,
                Step::Open(node, scope) => match node.value() {
                    Node::Document | Node::Fragment => {
                        for child in node.children().rev() {
                            stack.push(Step::Open(child, TraversalScope::IncludeNode));
                        }
                    }
                    Node::Element(element) => {
                        let include = scope == TraversalScope::IncludeNode;
                        if include {
                            serializer.start_elem(
                                element.name.clone(),
                                element.attrs.iter().map(|(k, v)| (k, v.as_str())),
                            )?;
                            stack.push(Step::Close(element.name.clone()));
                        }
                        for child in node.children().rev() {
                            stack.push(Step::Open(child, TraversalScope::IncludeNode));
                        }
                    }
                    Node::Doctype(name) => {
                        if scope == TraversalScope::IncludeNode {
                            serializer.write_doctype(name)?;
                        }
                    }
                    Node::Text(text) => {
                        if scope == TraversalScope::IncludeNode {
                            serializer.write_text(text)?;
                        }
                    }
                    Node::Comment(comment) => {
                        if scope == TraversalScope::IncludeNode {
                            serializer.write_comment(comment)?;
                        }
                    }
                    Node::ProcessingInstruction { target, data } => {
                        if scope == TraversalScope::IncludeNode {
                            serializer.write_processing_instruction(target, data)?;
                        }
                    }
                },
            }
        }
        Ok(())
    }
}

/// html5ever only passes back handles that this sink created, for nodes of the kind it asks about.
/// Every method still treats any other handle as a no-op, so a parser bug cannot abort the process.
struct DomSink {
    tree: RefCell<Tree<Node>>,
    /// Name reported for a handle that is not an element.
    unnamed: RefCell<QualName>,
}

impl DomSink {
    fn new() -> Self {
        Self {
            tree: RefCell::new(Tree::new(Node::Document)),
            unnamed: RefCell::new(QualName::new(None, "".into(), "".into())),
        }
    }
}

impl TreeSink for DomSink {
    type Handle = NodeId;
    type Output = Document;
    type ElemName<'a> = Ref<'a, QualName>;

    fn finish(self) -> Self::Output {
        Document {
            tree: self.tree.into_inner(),
        }
    }

    fn parse_error(&self, _msg: Cow<'static, str>) {}

    fn get_document(&self) -> Self::Handle {
        self.tree.borrow().root().id()
    }

    fn elem_name<'a>(&'a self, target: &'a Self::Handle) -> Self::ElemName<'a> {
        Ref::filter_map(self.tree.borrow(), |tree| {
            Some(&tree.get(*target)?.value().as_element()?.name)
        })
        .unwrap_or_else(|_| self.unnamed.borrow())
    }

    fn create_element(
        &self,
        name: QualName,
        attrs: Vec<Attribute>,
        flags: ElementFlags,
    ) -> Self::Handle {
        let mut tree = self.tree.borrow_mut();
        let attrs = attrs
            .into_iter()
            .map(|attr| (attr.name, attr.value.to_string()))
            .collect();
        let element = Element {
            name,
            attrs,
            mathml_annotation_xml_integration_point: flags.mathml_annotation_xml_integration_point,
        };
        let mut node = tree.orphan(Node::Element(element));
        if flags.template {
            node.append(Node::Fragment);
        }
        node.id()
    }

    fn create_comment(&self, text: StrTendril) -> Self::Handle {
        self.tree
            .borrow_mut()
            .orphan(Node::Comment(text.to_string()))
            .id()
    }

    fn create_pi(&self, target: StrTendril, data: StrTendril) -> Self::Handle {
        self.tree
            .borrow_mut()
            .orphan(Node::ProcessingInstruction {
                target: target.to_string(),
                data: data.to_string(),
            })
            .id()
    }

    fn append(&self, parent: &Self::Handle, child: NodeOrText<Self::Handle>) {
        let mut tree = self.tree.borrow_mut();
        match child {
            NodeOrText::AppendNode(id) => {
                let Some(mut child) = tree.get_mut(id) else {
                    return;
                };
                child.detach();
                if let Some(mut parent) = tree.get_mut(*parent) {
                    parent.append_id(id);
                }
            }
            NodeOrText::AppendText(text) => {
                let Some(mut parent) = tree.get_mut(*parent) else {
                    return;
                };
                let merged = parent
                    .last_child()
                    .is_some_and(|mut last| match last.value() {
                        Node::Text(existing) => {
                            existing.push_str(&text);
                            true
                        }
                        _ => false,
                    });
                if !merged {
                    parent.append(Node::Text(text.to_string()));
                }
            }
        }
    }

    fn append_based_on_parent_node(
        &self,
        element: &Self::Handle,
        prev_element: &Self::Handle,
        child: NodeOrText<Self::Handle>,
    ) {
        let has_parent = self
            .tree
            .borrow()
            .get(*element)
            .is_some_and(|node| node.parent().is_some());
        if has_parent {
            self.append_before_sibling(element, child);
        } else {
            self.append(prev_element, child);
        }
    }

    fn append_doctype_to_document(
        &self,
        name: StrTendril,
        _public_id: StrTendril,
        _system_id: StrTendril,
    ) {
        self.tree
            .borrow_mut()
            .root_mut()
            .append(Node::Doctype(name.to_string()));
    }

    fn get_template_contents(&self, target: &Self::Handle) -> Self::Handle {
        self.tree
            .borrow()
            .get(*target)
            .and_then(|template| template.first_child())
            .map_or(*target, |fragment| fragment.id())
    }

    fn same_node(&self, x: &Self::Handle, y: &Self::Handle) -> bool {
        x == y
    }

    fn set_quirks_mode(&self, _mode: QuirksMode) {}

    fn append_before_sibling(&self, sibling: &Self::Handle, new_node: NodeOrText<Self::Handle>) {
        let mut tree = self.tree.borrow_mut();
        if let NodeOrText::AppendNode(id) = new_node {
            let Some(mut node) = tree.get_mut(id) else {
                return;
            };
            node.detach();
        }
        let Some(mut sibling) = tree.get_mut(*sibling) else {
            return;
        };
        if sibling.parent().is_some() {
            match new_node {
                NodeOrText::AppendNode(id) => {
                    sibling.insert_id_before(id);
                }
                NodeOrText::AppendText(text) => {
                    let merged =
                        sibling
                            .prev_sibling()
                            .is_some_and(|mut prev| match prev.value() {
                                Node::Text(existing) => {
                                    existing.push_str(&text);
                                    true
                                }
                                _ => false,
                            });
                    if !merged {
                        sibling.insert_before(Node::Text(text.to_string()));
                    }
                }
            }
        }
    }

    fn add_attrs_if_missing(&self, target: &Self::Handle, attrs: Vec<Attribute>) {
        let mut tree = self.tree.borrow_mut();
        let Some(mut node) = tree.get_mut(*target) else {
            return;
        };
        let Node::Element(element) = node.value() else {
            return;
        };
        for attr in attrs {
            if !element.attrs.iter().any(|(name, _)| *name == attr.name) {
                element.attrs.push((attr.name, attr.value.to_string()));
            }
        }
    }

    fn remove_from_parent(&self, target: &Self::Handle) {
        if let Some(mut node) = self.tree.borrow_mut().get_mut(*target) {
            node.detach();
        }
    }

    fn reparent_children(&self, node: &Self::Handle, new_parent: &Self::Handle) {
        if node == new_parent {
            return;
        }
        if let Some(mut new_parent) = self.tree.borrow_mut().get_mut(*new_parent) {
            new_parent.reparent_from_id_append(*node);
        }
    }

    fn is_mathml_annotation_xml_integration_point(&self, handle: &Self::Handle) -> bool {
        self.tree
            .borrow()
            .get(*handle)
            .and_then(|node| node.value().as_element())
            .is_some_and(|element| element.mathml_annotation_xml_integration_point)
    }
}
