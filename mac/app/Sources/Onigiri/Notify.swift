// Notificações do painel → Central de Notificações do Mac.
// A WKWebView não tem `window.Notification`; este shim cria um que manda
// título/corpo pro app, e o app mostra pelo UNUserNotificationCenter.
// Clicar na notificação traz a janela e roda o onclick original (abre a conversa).
import AppKit
import UserNotifications
import WebKit

let NOTIFY_SHIM = """
(() => {
  if (window.__onigiriNotify) return;
  window.__onigiriNotify = true;
  const live = new Map();
  let seq = 0;
  class OnigiriNotification {
    static permission = 'granted';
    static requestPermission(cb) {
      try { window.webkit.messageHandlers.onigiriNotify.postMessage({ type: 'ask' }); } catch {}
      if (cb) cb('granted');
      return Promise.resolve('granted');
    }
    constructor(title, opts = {}) {
      this.id = String(++seq);
      this.title = title; this.body = opts.body || ''; this.tag = opts.tag || '';
      this.onclick = null; this.onclose = null;
      live.set(this.id, this);
      if (live.size > 50) live.delete(live.keys().next().value);
      try {
        window.webkit.messageHandlers.onigiriNotify.postMessage({ type: 'show', id: this.id, title: String(title || ''), body: String(this.body), tag: String(this.tag) });
      } catch {}
    }
    close() {
      live.delete(this.id);
      try { window.webkit.messageHandlers.onigiriNotify.postMessage({ type: 'close', id: this.id, tag: this.tag }); } catch {}
    }
    addEventListener(ev, fn) { if (ev === 'click') this.onclick = fn; }
  }
  window.Notification = OnigiriNotification;
  window.__onigiriNotifyClick = (id) => {
    const n = live.get(id);
    if (n && typeof n.onclick === 'function') n.onclick({ target: n });
  };
})();
"""

final class Notifier: NSObject, WKScriptMessageHandler, UNUserNotificationCenterDelegate {
    static let shared = Notifier()
    weak var webView: WKWebView?
    private let center = UNUserNotificationCenter.current()

    func install(on config: WKWebViewConfiguration) {
        config.userContentController.addUserScript(
            WKUserScript(source: NOTIFY_SHIM, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        config.userContentController.add(self, name: "onigiriNotify")
        center.delegate = self
        askPermission()
    }

    func askPermission() {
        center.requestAuthorization(options: [.alert, .sound, .badge]) { _, _ in }
    }

    func userContentController(_ ucc: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let d = message.body as? [String: Any], let type = d["type"] as? String else { return }
        switch type {
        case "ask":
            askPermission()
        case "show":
            let id = d["id"] as? String ?? UUID().uuidString
            let tag = (d["tag"] as? String).flatMap { $0.isEmpty ? nil : $0 } ?? id
            let content = UNMutableNotificationContent()
            content.title = d["title"] as? String ?? "Onigiri"
            content.body = d["body"] as? String ?? ""
            content.sound = .default
            content.threadIdentifier = tag
            content.userInfo = ["id": id]
            // mesma tag (mesmo lead) substitui a anterior, igual ao navegador
            center.add(UNNotificationRequest(identifier: tag, content: content, trigger: nil))
        case "close":
            if let tag = d["tag"] as? String, !tag.isEmpty {
                center.removeDeliveredNotifications(withIdentifiers: [tag])
            }
        default: break
        }
    }

    // mostra mesmo com o app na frente (o painel já decide quando não avisar)
    func userNotificationCenter(_ c: UNUserNotificationCenter, willPresent n: UNNotification,
                                withCompletionHandler done: @escaping (UNNotificationPresentationOptions) -> Void) {
        done([.banner, .sound, .list])
    }

    func userNotificationCenter(_ c: UNUserNotificationCenter, didReceive r: UNNotificationResponse,
                                withCompletionHandler done: @escaping () -> Void) {
        let id = r.notification.request.content.userInfo["id"] as? String ?? ""
        DispatchQueue.main.async {
            NSApp.activate()
            AppDelegate.shared?.showMain()
            let safe = id.replacingOccurrences(of: "'", with: "")
            self.webView?.evaluateJavaScript("window.__onigiriNotifyClick && window.__onigiriNotifyClick('\(safe)')")
            done()
        }
    }
}
