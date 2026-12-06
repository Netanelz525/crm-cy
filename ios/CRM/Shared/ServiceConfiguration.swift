import Foundation

// Both bundles must authenticate and upload against the same first-party origin.
enum CRMServiceConfiguration {
    static let baseURL = URL(string: "https://crm.internationalaaeinc.org")!
    private static let legacyHost = "crm-cy-nu.vercel.app"

    static func isClerkHost(_ host: String?, baseURL: URL) -> Bool {
        guard let host, let baseHost = baseURL.host else { return false }
        return ["live-urchin-40.clerk.accounts.dev", "live-urchin-40.accounts.dev",
                "clerk.\(baseHost)", "accounts.\(baseHost)"].contains(host)
    }

    static func migratedURL(_ url: URL) -> URL? {
        guard url.scheme == "https", url.host == legacyHost,
              url.port == nil || url.port == 443,
              url.user == nil, url.password == nil,
              var components = URLComponents(url: url, resolvingAgainstBaseURL: false) else { return nil }
        components.host = baseURL.host
        components.port = nil
        return components.url
    }
}
