// Onigiri para Mac: o painel numa janela própria.
// URL do painel: `defaults write dev.onigiri.mac PanelURL https://seu-painel.example.com/`
// Login fica salvo (WKWebsiteDataStore padrão), PDFs abrem numa janela do app,
// downloads vão para ~/Downloads, links de fora abrem no navegador
// e confirm()/alert() do painel viram alertas do Mac. Ao abrir, garante que o robô (launchd) está rodando.
import AppKit
import WebKit

let HOME_URL = URL(string: UserDefaults.standard.string(forKey: "PanelURL") ?? "http://127.0.0.1:4321/")!
let APP_HOSTS: Set<String> = [HOME_URL.host?.lowercased() ?? "127.0.0.1"]

func isAppURL(_ url: URL?) -> Bool {
    guard let host = url?.host?.lowercased() else { return false }
    return APP_HOSTS.contains(host)
}

// MARK: - Janela com o painel

final class BrowserWindow: NSWindowController, WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate {
    let webView: WKWebView
    private var downloadTargets: [ObjectIdentifier: URL] = [:]
    private let isMain: Bool

    init(url: URL?, configuration: WKWebViewConfiguration, isMain: Bool, title: String = "Onigiri") {
        self.isMain = isMain
        webView = WKWebView(frame: .zero, configuration: configuration)
        webView.allowsBackForwardNavigationGestures = true
        webView.allowsMagnification = true
        webView.customUserAgent = nil
        webView.isInspectable = true

        let window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: isMain ? 1320 : 880, height: isMain ? 860 : 1000),
            styleMask: [.titled, .closable, .miniaturizable, .resizable],
            backing: .buffered, defer: false)
        window.title = title
        window.titlebarAppearsTransparent = true
        window.titleVisibility = .hidden
        window.minSize = NSSize(width: 760, height: 520)
        window.contentView = webView
        window.isReleasedWhenClosed = false
        window.tabbingMode = .disallowed
        super.init(window: window)

        webView.navigationDelegate = self
        webView.uiDelegate = self
        if isMain {
            window.setFrameAutosaveName("OnigiriMain")
            if !window.setFrameUsingName("OnigiriMain") { window.center() }
        } else {
            window.center()
        }
        if let url { webView.load(URLRequest(url: url)) }
    }

    required init?(coder: NSCoder) { fatalError() }

    // MARK: navegação

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = action.request.url else { return decisionHandler(.cancel) }
        if action.shouldPerformDownload { return decisionHandler(.download) }
        let scheme = url.scheme?.lowercased() ?? ""
        if ["about", "blob", "data"].contains(scheme) || isAppURL(url) { return decisionHandler(.allow) }
        // WhatsApp, Instagram, sites dos leads etc.: navegador padrão
        if action.targetFrame?.isMainFrame ?? true {
            NSWorkspace.shared.open(url)
            return decisionHandler(.cancel)
        }
        decisionHandler(.allow) // iframes de terceiros (ex.: mapa)
    }

    func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse, decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        if let http = response.response as? HTTPURLResponse,
           let disp = http.value(forHTTPHeaderField: "Content-Disposition")?.lowercased(), disp.hasPrefix("attachment") {
            return decisionHandler(.download)
        }
        decisionHandler(response.canShowMIMEType ? .allow : .download)
    }

    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) { download.delegate = self }
    func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) { download.delegate = self }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        if !isMain, let t = webView.title, !t.isEmpty { window?.title = t }
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        showOffline(error)
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { webView.reload() }

    private func showOffline(_ error: Error) {
        let ns = error as NSError
        if ns.code == NSURLErrorCancelled || ns.domain == "WebKitErrorDomain" { return }
        let html = """
        <html><body style="font:15px -apple-system;display:grid;place-items:center;height:100vh;margin:0;color:#1d1d1f;background:#fff">
        <div style="text-align:center"><div style="font-size:42px">🍙</div><h2 style="margin:10px 0 6px">Sem conexão com o Onigiri</h2>
        <p style="color:#6e6e73">\(ns.localizedDescription)</p>
        <p><a href="\(HOME_URL.absoluteString)" style="color:#0071e3">Tentar de novo</a></p></div></body></html>
        """
        webView.loadHTMLString(html, baseURL: nil)
    }

    // MARK: janelas novas (target=_blank, window.open)

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        guard let url = action.request.url else { return nil }
        if !isAppURL(url) {
            NSWorkspace.shared.open(url)
            return nil
        }
        // PDF e outras páginas do Onigiri: janela do próprio app
        let child = BrowserWindow(url: nil, configuration: configuration, isMain: false, title: "Onigiri")
        AppDelegate.shared.keep(child)
        child.showWindow(nil)
        return child.webView
    }

    func webViewDidClose(_ webView: WKWebView) { window?.close() }

    // MARK: alert / confirm / prompt do painel

    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
        let a = NSAlert(); a.messageText = "Onigiri"; a.informativeText = message; a.addButton(withTitle: "OK")
        present(a) { _ in completionHandler() }
    }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        let a = NSAlert(); a.messageText = message; a.addButton(withTitle: "OK"); a.addButton(withTitle: "Cancelar")
        present(a) { completionHandler($0 == .alertFirstButtonReturn) }
    }

    func webView(_ webView: WKWebView, runJavaScriptTextInputPanelWithPrompt prompt: String, defaultText: String?, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (String?) -> Void) {
        let a = NSAlert(); a.messageText = prompt; a.addButton(withTitle: "OK"); a.addButton(withTitle: "Cancelar")
        let field = NSTextField(frame: NSRect(x: 0, y: 0, width: 280, height: 24)); field.stringValue = defaultText ?? ""
        a.accessoryView = field
        present(a) { completionHandler($0 == .alertFirstButtonReturn ? field.stringValue : nil) }
    }

    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
        let panel = NSOpenPanel()
        panel.allowsMultipleSelection = parameters.allowsMultipleSelection
        panel.canChooseDirectories = parameters.allowsDirectories
        panel.canChooseFiles = true
        panel.begin { completionHandler($0 == .OK ? panel.urls : nil) }
    }

    private func present(_ alert: NSAlert, _ done: @escaping (NSApplication.ModalResponse) -> Void) {
        if let w = window { alert.beginSheetModal(for: w, completionHandler: done) } else { done(alert.runModal()) }
    }

    // MARK: downloads → ~/Downloads

    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String, completionHandler: @escaping (URL?) -> Void) {
        let dir = FileManager.default.urls(for: .downloadsDirectory, in: .userDomainMask)[0]
        var target = dir.appendingPathComponent(suggestedFilename)
        let base = target.deletingPathExtension().lastPathComponent
        let ext = target.pathExtension
        var n = 2
        while FileManager.default.fileExists(atPath: target.path) {
            target = dir.appendingPathComponent(ext.isEmpty ? "\(base) \(n)" : "\(base) \(n).\(ext)")
            n += 1
        }
        downloadTargets[ObjectIdentifier(download)] = target
        completionHandler(target)
    }

    func downloadDidFinish(_ download: WKDownload) {
        if let url = downloadTargets.removeValue(forKey: ObjectIdentifier(download)) {
            NSWorkspace.shared.activateFileViewerSelecting([url])
        }
    }

    func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        downloadTargets.removeValue(forKey: ObjectIdentifier(download))
        let a = NSAlert(error: error); present(a) { _ in }
    }
}

// MARK: - App

final class AppDelegate: NSObject, NSApplicationDelegate, NSWindowDelegate {
    static var shared: AppDelegate!
    var main: BrowserWindow!
    private var others: [BrowserWindow] = []

    func keep(_ w: BrowserWindow) {
        others.append(w)
        NotificationCenter.default.addObserver(forName: NSWindow.willCloseNotification, object: w.window, queue: .main) { [weak self, weak w] _ in
            self?.others.removeAll { $0 === w }
        }
    }

    func applicationDidFinishLaunching(_ note: Notification) {
        AppDelegate.shared = self
        buildMenu()
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .default() // login fica salvo entre aberturas
        config.preferences.isElementFullscreenEnabled = true
        config.defaultWebpagePreferences.allowsContentJavaScript = true
        Notifier.shared.install(on: config) // avisos de nova resposta → Central de Notificações
        main = BrowserWindow(url: HOME_URL, configuration: config, isMain: true)
        Notifier.shared.webView = main.webView
        main.showWindow(nil)
        NSApp.activate()
        ensureRobot()
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        if !flag { main.showWindow(nil) }
        return true
    }

    // fechar a janela não encerra o app (igual Mensagens/Mail); ⌘Q encerra
    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { false }

    /// Mesmo papel do atalho antigo: se o robô do launchd não estiver carregado, carrega.
    private func ensureRobot() {
        DispatchQueue.global(qos: .utility).async {
            let uid = getuid()
            let label = "gui/\(uid)/com.example.onigiri-robot"
            let plist = NSHomeDirectory() + "/Library/LaunchAgents/com.example.onigiri-robot.plist"
            guard FileManager.default.fileExists(atPath: plist) else { return }
            if Self.run("/bin/launchctl", ["print", label]) != 0 {
                _ = Self.run("/bin/launchctl", ["bootstrap", "gui/\(uid)", plist])
            }
        }
    }

    @discardableResult
    static func run(_ path: String, _ args: [String]) -> Int32 {
        let p = Process()
        p.executableURL = URL(fileURLWithPath: path)
        p.arguments = args
        p.standardOutput = FileHandle.nullDevice
        p.standardError = FileHandle.nullDevice
        do { try p.run(); p.waitUntilExit(); return p.terminationStatus } catch { return -1 }
    }

    // MARK: ações do menu

    private var activeWeb: WKWebView? {
        (NSApp.keyWindow?.windowController as? BrowserWindow)?.webView ?? main.webView
    }
    @objc func goHome() { main.showWindow(nil); main.webView.load(URLRequest(url: HOME_URL)) }
    @objc func reload() { activeWeb?.reload() }
    @objc func goBack() { activeWeb?.goBack() }
    @objc func goForward() { activeWeb?.goForward() }
    @objc func zoomIn() { if let w = activeWeb { w.pageZoom = min(2, w.pageZoom + 0.1) } }
    @objc func zoomOut() { if let w = activeWeb { w.pageZoom = max(0.5, w.pageZoom - 0.1) } }
    @objc func zoomReset() { activeWeb?.pageZoom = 1 }
    @objc func openInBrowser() { if let u = activeWeb?.url { NSWorkspace.shared.open(u) } }
    @objc func copyLink() {
        guard let u = activeWeb?.url else { return }
        NSPasteboard.general.clearContents(); NSPasteboard.general.setString(u.absoluteString, forType: .string)
    }
    @objc func showMain() { main.showWindow(nil) }
    @objc func restartRobot() {
        DispatchQueue.global().async {
            let code = Self.run("/bin/launchctl", ["kickstart", "-k", "gui/\(getuid())/com.example.onigiri-robot"])
            DispatchQueue.main.async {
                let a = NSAlert()
                a.messageText = code == 0 ? "Robô reiniciado" : "Não consegui reiniciar o robô"
                a.informativeText = code == 0 ? "Ele volta a aparecer online no painel em alguns segundos." : "Confira se o robô está instalado (com.example.onigiri-robot)."
                a.runModal()
            }
        }
    }

    private func buildMenu() {
        let bar = NSMenu()
        func item(_ title: String, _ sel: Selector?, _ key: String = "", _ mods: NSEvent.ModifierFlags = .command, target: AnyObject? = nil) -> NSMenuItem {
            let i = NSMenuItem(title: title, action: sel, keyEquivalent: key)
            i.keyEquivalentModifierMask = mods
            if let target { i.target = target }
            return i
        }
        func menu(_ title: String, _ items: [NSMenuItem]) -> NSMenuItem {
            let m = NSMenu(title: title); items.forEach { m.addItem($0) }
            let top = NSMenuItem(); top.submenu = m; bar.addItem(top); return top
        }

        _ = menu("Onigiri", [
            item("Sobre o Onigiri", #selector(NSApplication.orderFrontStandardAboutPanel(_:)), target: NSApp),
            .separator(),
            item("Reiniciar robô do Mac", #selector(restartRobot), target: self),
            .separator(),
            item("Ocultar Onigiri", #selector(NSApplication.hide(_:)), "h", target: NSApp),
            item("Ocultar outros", #selector(NSApplication.hideOtherApplications(_:)), "h", [.command, .option], target: NSApp),
            .separator(),
            item("Sair do Onigiri", #selector(NSApplication.terminate(_:)), "q", target: NSApp),
        ])
        _ = menu("Editar", [
            item("Desfazer", Selector(("undo:")), "z"),
            item("Refazer", Selector(("redo:")), "z", [.command, .shift]),
            .separator(),
            item("Recortar", #selector(NSText.cut(_:)), "x"),
            item("Copiar", #selector(NSText.copy(_:)), "c"),
            item("Colar", #selector(NSText.paste(_:)), "v"),
            item("Selecionar tudo", #selector(NSText.selectAll(_:)), "a"),
        ])
        _ = menu("Visualizar", [
            item("Recarregar", #selector(reload), "r", target: self),
            item("Início", #selector(goHome), "1", [.command, .shift], target: self),
            .separator(),
            item("Voltar", #selector(goBack), "[", target: self),
            item("Avançar", #selector(goForward), "]", target: self),
            .separator(),
            item("Aumentar", #selector(zoomIn), "+", target: self),
            item("Diminuir", #selector(zoomOut), "-", target: self),
            item("Tamanho real", #selector(zoomReset), "0", target: self),
            .separator(),
            item("Copiar link da página", #selector(copyLink), "l", [.command, .shift], target: self),
            item("Abrir no navegador", #selector(openInBrowser), "o", [.command, .shift], target: self),
            item("Tela cheia", #selector(NSWindow.toggleFullScreen(_:)), "f", [.command, .control]),
        ])
        let win = menu("Janela", [
            item("Onigiri", #selector(showMain), "0", [.command, .option], target: self),
            item("Minimizar", #selector(NSWindow.performMiniaturize(_:)), "m"),
            item("Fechar janela", #selector(NSWindow.performClose(_:)), "w"),
        ])
        NSApp.windowsMenu = win.submenu
        NSApp.mainMenu = bar
    }
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.setActivationPolicy(.regular)
app.run()
