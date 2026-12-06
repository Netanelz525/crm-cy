import Foundation

@main
struct NavigationPolicyChecks {
    static func main() {
        let base = URL(string: "https://crm.example")!
        func route(_ url: String, main: Bool? = true) -> CRMNavigationPolicy.Destination {
            CRMNavigationPolicy.destination(url: URL(string: url)!, baseURL: base, isMainFrame: main, sourceHost: "crm.example")
        }
        precondition(route("https://crm.example/sign-in") == .authenticate)
        precondition(route("https://crm.example/mobile/finish") == .embedded)
        precondition(route("https://live-urchin-40.clerk.accounts.dev/sync", main: false) == .embedded)
        precondition(route("https://live-urchin-40.clerk.accounts.dev/sign-in") == .authenticate)
        precondition(route("https://live-urchin-40.clerk.accounts.dev/v1/client/handshake") == .embedded)
        precondition(route("https://live-urchin-40.clerk.accounts.dev/v1/client/sync/") == .embedded)
        precondition(route("https://live-urchin-40.clerk.accounts.dev/v1/client/handshake-evil") == .authenticate)
        precondition(route("https://clerk.crm.example/v1/client/handshake") == .embedded)
        precondition(route("https://clerk.crm.example/v1/client/sync/") == .embedded)
        precondition(route("https://accounts.crm.example/sign-in") == .authenticate)
        precondition(route("https://other-app.accounts.dev/sign-in") == .external)
        precondition(route("https://clerk.crm.example.evil.example/v1/client/handshake") == .external)
        precondition(route("http://accounts.google.com/o/oauth2/auth") == .external)
        precondition(route("about:blank", main: false) == .embedded)
        precondition(route("https://accounts.google.com/o/oauth2/auth") == .authenticate)
        precondition(route("https://evilaccounts.dev/") == .external)
        precondition(route("https://wa.me/123") == .external)
        precondition(route("javascript:alert(1)") == .blocked)
        precondition(CRMNavigationPolicy.isExpectedCancellation(NSError(domain: "WebKitErrorDomain", code: 102)))
        precondition(CRMNavigationPolicy.isExpectedCancellation(NSError(domain: NSURLErrorDomain, code: NSURLErrorCancelled)))
        precondition(!CRMNavigationPolicy.isExpectedCancellation(NSError(domain: NSURLErrorDomain, code: NSURLErrorNotConnectedToInternet)))
        let oldLink = URL(string: "https://crm-cy-nu.vercel.app/attendance/session?id=42#students")!
        precondition(CRMServiceConfiguration.migratedURL(oldLink)?.absoluteString ==
                     "https://crm.internationalaaeinc.org/attendance/session?id=42#students")
        for url in ["http://crm-cy-nu.vercel.app/", "https://crm-cy-nu.vercel.app.evil.example/",
                    "https://crm-cy-nu.vercel.app:8443/", "https://user@crm-cy-nu.vercel.app/",
                    "https://crm.internationalaaeinc.org/attendance"] {
            precondition(CRMServiceConfiguration.migratedURL(URL(string: url)!) == nil)
        }
        print("Native authentication navigation and domain migration checks passed")
    }
}
