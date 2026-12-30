//! Generates the server trait, dispatcher, client, and paths of every service (ADR-0081).
//!
//! `build.rs` and `tests/service_generator.rs` both include this file, so the tests cover the code
//! that runs in the build. It must not panic: each problem becomes a build error.

use std::collections::HashMap;
use std::error::Error;
use std::fmt::Write as _;

use prost_build::{Method, Service, ServiceGenerator};
use protox::prost_reflect::{DescriptorPool, DynamicMessage, ExtensionDescriptor, Value};

/// A policy as (name of the authorizer method, name of the capability type).
type Policy = (&'static str, &'static str);

/// Maps `sigo.rpc.v1.AuthPolicy`. `AUTH_POLICY_UNSPECIFIED` and unknown values are not policies.
fn policy(number: i32) -> Option<Policy> {
    Some(match number {
        1 => ("authorize_public", "PublicCtx"),
        2 => ("authorize_local_owner", "LocalOwnerCtx"),
        3 => ("authorize_relay_device", "RelayDeviceCtx"),
        4 => ("authorize_trusted_relay", "TrustedRelayCtx"),
        5 => ("authorize_workbench", "WorkbenchCtx"),
        6 => ("authorize_runtime_internal", "RuntimeInternalCtx"),
        _ => return None,
    })
}

#[expect(
    clippy::struct_excessive_bools,
    reason = "each one is a separate protobuf option of `rpc.proto`"
)]
#[derive(Clone, Copy)]
struct MethodOptions {
    policy: Policy,
    requires_remote_write: bool,
    approval_guarded: bool,
    person_only: bool,
    runs_to_completion: bool,
}

/// Checked `sigo.rpc.v1` options of every method, by full path such as `/pkg.Service/Method`.
pub(crate) struct SigoServiceGenerator {
    methods: HashMap<String, MethodOptions>,
}

impl SigoServiceGenerator {
    /// Reads the options of every service in `pool`. The error names each method that has no policy.
    pub(crate) fn new(pool: &DescriptorPool) -> Result<Self, Box<dyn Error>> {
        let extension = |name: &str| -> Result<ExtensionDescriptor, Box<dyn Error>> {
            pool.get_extension_by_name(name)
                .ok_or_else(|| format!("protobuf option `{name}` is not declared").into())
        };
        let default_auth = extension("sigo.rpc.v1.default_auth")?;
        let auth = extension("sigo.rpc.v1.auth")?;
        let requires_remote_write = extension("sigo.rpc.v1.requires_remote_write")?;
        let approval_guarded = extension("sigo.rpc.v1.approval_guarded")?;
        let person_only = extension("sigo.rpc.v1.person_only")?;
        let runs_to_completion = extension("sigo.rpc.v1.runs_to_completion")?;

        let mut methods = HashMap::new();
        let mut problems = Vec::new();
        for service in pool.services() {
            let default = enum_option(&service.options(), &default_auth);
            for method in service.methods() {
                let path = format!("/{}/{}", service.full_name(), method.name());
                let options = method.options();
                // An explicit `auth` always wins, so an explicit UNSPECIFIED is an error as well.
                let Some(policy) = enum_option(&options, &auth).or(default).and_then(policy) else {
                    problems.push(format!(
                        "{path} has no AuthPolicy: set `option (sigo.rpc.v1.auth)` on the method or \
                         `option (sigo.rpc.v1.default_auth)` on its service, and not to \
                         AUTH_POLICY_UNSPECIFIED"
                    ));
                    continue;
                };
                let runs_to_completion = bool_option(&options, &runs_to_completion);
                if runs_to_completion
                    && (method.is_client_streaming() || method.is_server_streaming())
                {
                    problems.push(format!(
                        "{path} is a streaming method, so it cannot set \
                         `option (sigo.rpc.v1.runs_to_completion)`"
                    ));
                    continue;
                }
                methods.insert(
                    path,
                    MethodOptions {
                        policy,
                        requires_remote_write: bool_option(&options, &requires_remote_write),
                        approval_guarded: bool_option(&options, &approval_guarded),
                        person_only: bool_option(&options, &person_only),
                        runs_to_completion,
                    },
                );
            }
        }
        if problems.is_empty() {
            Ok(Self { methods })
        } else {
            Err(problems.join("\n").into())
        }
    }
}

fn enum_option(options: &DynamicMessage, extension: &ExtensionDescriptor) -> Option<i32> {
    if !options.has_extension(extension) {
        return None;
    }
    match options.get_extension(extension).as_ref() {
        Value::EnumNumber(number) => Some(*number),
        _ => None,
    }
}

fn bool_option(options: &DynamicMessage, extension: &ExtensionDescriptor) -> bool {
    matches!(options.get_extension(extension).as_ref(), Value::Bool(true))
}

/// `EnvironmentService` becomes `environment_service`.
fn snake_case(name: &str) -> String {
    let mut snake = String::with_capacity(name.len() + 4);
    let mut after_lowercase = false;
    for ch in name.chars() {
        if ch.is_ascii_uppercase() && after_lowercase {
            snake.push('_');
        }
        after_lowercase = !ch.is_ascii_uppercase();
        snake.push(ch.to_ascii_lowercase());
    }
    snake
}

/// Name of the path constant, taken from the Rust method name that `prost-build` chose.
fn constant_name(method: &Method) -> String {
    method.name.trim_start_matches("r#").to_ascii_uppercase()
}

impl ServiceGenerator for SigoServiceGenerator {
    fn generate(&mut self, service: Service, out: &mut String) {
        let service_path = format!("/{}.{}", service.package, service.proto_name);
        let mut methods = Vec::with_capacity(service.methods.len());
        for method in &service.methods {
            let path = format!("{service_path}/{}", method.proto_name);
            let Some(options) = self.methods.get(&path) else {
                // The pool and the compiled files differ. Never generate a method without a policy.
                let _ = writeln!(
                    out,
                    "compile_error!(\"no AuthPolicy was read for {path}\");"
                );
                return;
            };
            methods.push((method, path, *options));
        }
        let module = snake_case(&service.name);
        // Writing to a `String` cannot fail.
        let _ = write_paths(out, &module, &service_path, &methods);
        let _ = write_trait(out, &service, &methods);
        let _ = write_dispatcher(out, &service.name, &module, &methods);
        let _ = write_client(out, &service.name, &module, &methods);
    }
}

type Methods<'a> = [(&'a Method, String, MethodOptions)];

fn write_paths(
    out: &mut String,
    module: &str,
    service_path: &str,
    methods: &Methods<'_>,
) -> std::fmt::Result {
    writeln!(
        out,
        "/// Paths of `{service_path}`.
pub mod {module} {{
    pub const SERVICE_NAME: &str = \"{service_path}\";
    /// Methods whose handler asks for an Operation approval. For audits only.
    pub const APPROVAL_GUARDED_METHODS: &[&str] = &["
    )?;
    for (method, _, options) in methods {
        if options.approval_guarded {
            writeln!(out, "        methods::{},", constant_name(method))?;
        }
    }
    writeln!(
        out,
        "    ];
    /// Methods only a person may call. The Host daemon checks this before it forwards a call.
    pub const PERSON_ONLY_METHODS: &[&str] = &["
    )?;
    for (method, _, options) in methods {
        if options.person_only {
            writeln!(out, "        methods::{},", constant_name(method))?;
        }
    }
    writeln!(
        out,
        "    ];
    /// Methods with `requires_remote_write`. For the Runtime's, the Host daemon checks it before it
    /// forwards a call.
    pub const REMOTE_WRITE_METHODS: &[&str] = &["
    )?;
    for (method, _, options) in methods {
        if options.requires_remote_write {
            writeln!(out, "        methods::{},", constant_name(method))?;
        }
    }
    writeln!(out, "    ];\n    pub mod methods {{")?;
    for (method, path, _) in methods {
        writeln!(
            out,
            "        pub const {}: &str = \"{path}\";",
            constant_name(method)
        )?;
    }
    writeln!(out, "    }}\n}}")
}

fn write_trait(out: &mut String, service: &Service, methods: &Methods<'_>) -> std::fmt::Result {
    for line in &service.comments.leading {
        writeln!(out, "///{line}")?;
    }
    writeln!(
        out,
        "pub trait {}<A: ::sigo_rpc::RpcAuthorizer>: Send + Sync + 'static {{",
        service.name
    )?;
    for (method, _, options) in methods {
        for line in &method.comments.leading {
            writeln!(out, "    ///{line}")?;
        }
        let (request, response) = (&method.input_type, &method.output_type);
        let requests = if method.client_streaming {
            format!("requests: ::sigo_rpc::RequestStream<{request}>")
        } else {
            format!("request: {request}")
        };
        let (responses, output) = if method.server_streaming {
            (
                format!(", responses: ::sigo_rpc::ResponseSink<{response}>"),
                "()",
            )
        } else {
            (String::new(), response.as_str())
        };
        writeln!(
            out,
            "    fn {}(&self, caller: A::{}, {requests}{responses}) -> impl ::core::future::Future<Output = ::core::result::Result<{output}, ::sigo_rpc::Trailer>> + Send;",
            method.name, options.policy.1
        )?;
    }
    writeln!(out, "}}")
}

fn write_dispatcher(
    out: &mut String,
    name: &str,
    module: &str,
    methods: &Methods<'_>,
) -> std::fmt::Result {
    writeln!(
        out,
        "/// Serves an implementation of [`{name}`] through an `RpcRouter`.
pub struct {name}Server<T>(::std::sync::Arc<T>);
impl<T> {name}Server<T> {{
    pub fn new(service: T) -> Self {{
        Self(::std::sync::Arc::new(service))
    }}
}}
impl<A: ::sigo_rpc::RpcAuthorizer, T: {name}<A>> ::sigo_rpc::ServiceDispatcher<A> for {name}Server<T> {{
    fn service_name(&self) -> &'static str {{
        {module}::SERVICE_NAME
    }}
    #[expect(clippy::allow_attributes, reason = \"the number of generated methods varies by service\")]
    #[allow(clippy::too_many_lines, reason = \"generated RPC dispatch has one arm per method (ADR-0107 section 8)\")]
    fn dispatch(
        &self,
        method: &str,
        authorizer: &A,
        caller: &A::Caller,
        call: ::sigo_rpc::RpcCall,
    ) -> ::core::result::Result<::core::option::Option<::sigo_rpc::RpcHandlerFuture>, ::sigo_rpc::Trailer> {{
        let ::sigo_rpc::RpcCall {{ requests, responses, context }} = call;
        ::core::result::Result::Ok(::core::option::Option::Some(match method {{"
    )?;
    for (method, _, options) in methods {
        write_dispatch_arm(out, method, options)?;
    }
    writeln!(
        out,
        "            _ => return ::core::result::Result::Ok(::core::option::Option::None),
        }}))
    }}
}}"
    )
}

fn write_dispatch_arm(
    out: &mut String,
    method: &Method,
    options: &MethodOptions,
) -> std::fmt::Result {
    writeln!(
        out,
        "            \"{}\" => {{
                let capability = authorizer.{}(caller, context)?;",
        method.proto_name, options.policy.0
    )?;
    if options.requires_remote_write {
        writeln!(
            out,
            "                authorizer.authorize_remote_write(caller)?;"
        )?;
    }
    let name = &method.name;
    writeln!(
        out,
        "                let service = ::std::sync::Arc::clone(&self.0);"
    )?;
    if method.client_streaming {
        writeln!(out, "                ::std::boxed::Box::pin(async move {{")?;
        if method.server_streaming {
            writeln!(
                out,
                "                    service.{name}(capability, ::sigo_rpc::RequestStream::new(requests), ::sigo_rpc::ResponseSink::new(responses)).await"
            )?;
        } else {
            writeln!(
                out,
                "                    let reply = service.{name}(capability, ::sigo_rpc::RequestStream::new(requests)).await?;
                    ::sigo_rpc::generated::send_response(&responses, &::sigo_rpc::generated::Message::encode_to_vec(&reply)).await"
            )?;
        }
        return writeln!(out, "                }})\n            }}");
    }

    let (serve, handler) = if method.server_streaming {
        (
            "server_stream(requests, ",
            format!(
                "service.{name}(capability, request, ::sigo_rpc::ResponseSink::new(responses)).await"
            ),
        )
    } else {
        (
            if options.runs_to_completion {
                "unary_to_completion(requests, responses, "
            } else {
                "unary(requests, responses, "
            },
            format!(
                "service.{name}(capability, request).await.map(|reply| ::sigo_rpc::generated::Message::encode_to_vec(&reply))"
            ),
        )
    };
    writeln!(
        out,
        "                ::sigo_rpc::generated::{serve}::std::boxed::Box::new(move |request| {{
                    ::sigo_rpc::RpcCapability::revalidate(&capability)?;
                    let request = ::sigo_rpc::generated::decode_request(&request)?;
                    ::core::result::Result::Ok(::std::boxed::Box::pin(async move {{ {handler} }}))
                }}))
            }}"
    )
}

fn write_client(
    out: &mut String,
    name: &str,
    module: &str,
    methods: &Methods<'_>,
) -> std::fmt::Result {
    writeln!(
        out,
        "/// Typed client of [`{name}`]. Clones share the session.
#[derive(Clone)]
pub struct {name}Client {{
    client: ::sigo_rpc::RpcClient,
}}
impl {name}Client {{
    pub fn new(client: ::sigo_rpc::RpcClient) -> Self {{
        Self {{ client }}
    }}"
    )?;
    for (method, _, _) in methods {
        let (request, response) = (&method.input_type, &method.output_type);
        let path = format!("{module}::methods::{}", constant_name(method));
        // (async, request argument, request value, result, client method, await)
        let (is_async, argument, value, result, call, wait) =
            match (method.client_streaming, method.server_streaming) {
                (false, false) => (
                    "async ",
                    format!("request: &{request}, "),
                    "request, ",
                    response.clone(),
                    "unary",
                    ".await",
                ),
                (false, true) => (
                    "async ",
                    format!("request: &{request}, "),
                    "request, ",
                    format!("::sigo_rpc::ServerResponseStream<{response}>"),
                    "server_stream",
                    ".await",
                ),
                (true, false) => (
                    "",
                    String::new(),
                    "",
                    format!("::sigo_rpc::ClientRequestSink<{request}, {response}>"),
                    "client_stream",
                    "",
                ),
                (true, true) => (
                    "",
                    String::new(),
                    "",
                    format!("::sigo_rpc::BidiStream<{request}, {response}>"),
                    "bidi_stream",
                    "",
                ),
            };
        writeln!(
            out,
            "    pub {is_async}fn {}(&self, {argument}options: ::sigo_rpc::RpcCallOptions) -> ::core::result::Result<{result}, ::sigo_rpc::RpcError> {{
        self.client.{call}({path}, {value}options){wait}
    }}",
            method.name
        )?;
    }
    writeln!(out, "}}")
}
