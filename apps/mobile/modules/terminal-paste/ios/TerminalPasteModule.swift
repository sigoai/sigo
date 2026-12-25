import ExpoModulesCore
import UIKit
import UniformTypeIdentifiers

public final class TerminalPasteModule: Module {
  public func definition() -> ModuleDefinition {
    Name("SigoTerminalPaste")
    View(TerminalPasteView.self) {
      Events("onPaste")
      AsyncFunction("cancel") { (view: TerminalPasteView, id: String) in
        view.cancel(id: id)
      }.runOnQueue(.main)
    }
  }
}

final class TerminalPasteView: ExpoView {
  private var active: (id: String, reader: TerminalPasteReader, deadline: DispatchWorkItem)?
  let onPaste = EventDispatcher()

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    pasteConfiguration = UIPasteConfiguration(acceptableTypeIdentifiers: [
      UTType.image.identifier, UTType.fileURL.identifier, UTType.plainText.identifier
    ])
    NotificationCenter.default.addObserver(
      self, selector: #selector(cancelOnBackground), name: UIApplication.didEnterBackgroundNotification,
      object: nil
    )
    mountControl()
  }

  private func mountControl() {
    let configuration = UIPasteControl.Configuration()
    configuration.displayMode = .iconOnly
    let control = UIPasteControl(configuration: configuration)
    control.translatesAutoresizingMaskIntoConstraints = false
    control.target = self
    control.accessibilityIdentifier = "terminal-system-paste"
    addSubview(control)
    NSLayoutConstraint.activate([
      control.topAnchor.constraint(equalTo: topAnchor),
      control.bottomAnchor.constraint(equalTo: bottomAnchor),
      control.leadingAnchor.constraint(equalTo: leadingAnchor),
      control.trailingAnchor.constraint(equalTo: trailingAnchor)
    ])
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    if window == nil { cancel() }
  }

  @objc private func cancelOnBackground() { cancel() }

  func cancel(id: String? = nil) {
    guard let read = active, id == nil || id == read.id else { return }
    active = nil
    read.deadline.cancel()
    read.reader.cancel()
  }

  override func paste(itemProviders: [NSItemProvider]) {
    cancel()
    let id = UUID().uuidString
    let reader = TerminalPasteReader()
    let deadline = DispatchWorkItem { [weak self] in
      self?.finish(id, ["kind": "failed"])
    }
    active = (id, reader, deadline)
    onPaste(["id": id, "kind": "start"])
    DispatchQueue.main.asyncAfter(deadline: .now() + TerminalPasteReader.timeout, execute: deadline)
    reader.read(itemProviders) { [weak self] payload in
      DispatchQueue.main.async { [weak self] in self?.finish(id, payload) }
    }
  }

  private func finish(_ id: String, _ payload: TerminalPasteReader.Payload) {
    guard active?.id == id else { return }
    cancel(id: id)
    onPaste(payload.merging(["id": id]) { value, _ in value })
  }
}
