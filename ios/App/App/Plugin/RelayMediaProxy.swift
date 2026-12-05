import Foundation
import Darwin
#if canImport(RelayCore)
import RelayCore
#endif

/// AVPlayer cannot present a client certificate, so relay media is played through LocalMediaServer's loopback port:
/// AVPlayer asks `http://127.0.0.1:<port>/__media/relay?u=<relay url>&k=<nonce>` and this proxy fetches the real URL over
/// the pinned mTLS session, adding the Jellyfin token itself, and streams the body back with Range passed through.
enum RelayMediaProxy {
    /// Per-process secret in every proxied URL, so other loopback clients cannot use the proxy as an authenticated fetcher.
    static let nonce: String = {
        var bytes = [UInt8](repeating: 0, count: 16)
        _ = SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes)
        return bytes.map { String(format: "%02x", $0) }.joined()
    }()

    static func proxiedUri(base: String, relayUrl: URL) -> String? {
        var allowed = CharacterSet.urlQueryAllowed
        allowed.remove(charactersIn: "&+=?#")
        guard RelayHTTP.isRelay(relayUrl), let enc = relayUrl.absoluteString.addingPercentEncoding(withAllowedCharacters: allowed) else { return nil }
        return "\(base)\(LocalMediaServer.PREFIX)relay?u=\(enc)&k=\(nonce)"
    }

    /// Blocking: runs on a LocalMediaServer worker thread and returns when the response has been fully streamed.
    static func serve(fd: Int32, head: Bool, query: [URLQueryItem], headers: [String: String]) {
        func q(_ n: String) -> String? { query.first(where: { $0.name == n })?.value }
        guard q("k") == nonce else {
            LocalMediaServer.writeText(fd: fd, status: 403, reason: "Forbidden", body: "Forbidden")
            return
        }
        guard let raw = q("u"), let url = URL(string: raw), RelayHTTP.isRelay(url) else {
            LocalMediaServer.writeText(fd: fd, status: 400, reason: "Bad Request", body: "Not a relay URL")
            return
        }
        // The server's own Jellyfin token, found by host (and port) so the web layer never has to hand it over.
        let session = JellyfinSessions.all().first { s in
            guard let u = URL(string: s.url) else { return false }
            return u.host?.lowercased() == url.host?.lowercased() && u.port == url.port
        }
        guard let session = session else {
            LocalMediaServer.writeText(fd: fd, status: 401, reason: "Unauthorized", body: "Not signed in")
            return
        }

        var req = URLRequest(url: url, timeoutInterval: 30)
        req.httpMethod = head ? "HEAD" : "GET"
        req.setValue("*/*", forHTTPHeaderField: "Accept")
        req.setValue("identity", forHTTPHeaderField: "Accept-Encoding") // keep Content-Length and Range offsets honest
        req.setValue(JellyfinAuth.header(token: session.token), forHTTPHeaderField: "Authorization")
        if let range = headers["range"] { req.setValue(range, forHTTPHeaderField: "Range") }
        req = RelayHTTP.prepare(req)

        let streamer = Streamer(fd: fd, head: head)
        let queue = OperationQueue()
        queue.maxConcurrentOperationCount = 1
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForRequest = 30
        config.urlCache = nil
        RelayHTTP.installDev(config)
        let urlSession = URLSession(configuration: config, delegate: streamer, delegateQueue: queue)
        _ = RelayChallenge.takeFailure()
        let task = urlSession.dataTask(with: req)
        streamer.task = task
        task.resume()
        streamer.done.wait()
        urlSession.invalidateAndCancel()
        if !streamer.headerSent {
            let pin = RelayChallenge.takeFailure()
            LocalMediaServer.writeText(fd: fd, status: 502, reason: "Bad Gateway", body: pin?.code ?? "unreachable")
        }
    }

    private final class Streamer: RelaySessionDelegate, URLSessionDataDelegate {
        let fd: Int32
        let head: Bool
        let done = DispatchSemaphore(value: 0)
        var headerSent = false
        weak var task: URLSessionDataTask?
        private var finished = false

        init(fd: Int32, head: Bool) { self.fd = fd; self.head = head; super.init() }

        func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse,
                        completionHandler: @escaping (URLSession.ResponseDisposition) -> Void) {
            guard let http = response as? HTTPURLResponse else { completionHandler(.cancel); return }
            var h = "HTTP/1.1 \(http.statusCode) \(HTTPURLResponse.localizedString(forStatusCode: http.statusCode).capitalized)\r\n"
            for name in ["Content-Type", "Content-Length", "Content-Range", "Accept-Ranges", "ETag", "Last-Modified"] {
                if let v = http.value(forHTTPHeaderField: name) { h += "\(name): \(v)\r\n" }
            }
            h += "Cache-Control: no-store\r\nConnection: close\r\n\r\n"
            headerSent = true
            if !LocalMediaServer.writeAll(fd: fd, data: Data(h.utf8)) { completionHandler(.cancel); return }
            completionHandler(head ? .cancel : .allow)
        }

        func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
            // Writing inline blocks this serial queue, which is the backpressure from AVPlayer's reads.
            if !LocalMediaServer.writeAll(fd: fd, data: data) { dataTask.cancel() }
        }

        func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
            if !finished { finished = true; done.signal() }
        }
    }
}
