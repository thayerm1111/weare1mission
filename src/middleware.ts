import { NextResponse, type NextRequest } from "next/server";
import { updateSession } from "@/lib/supabase/middleware";

/**
 * Runs on every non-static request.
 *  1. App CORS: requests from the native/installed app's origin
 *     (capacitor://localhost on iOS, https://localhost on Android) call the API
 *     cross-origin, so they need permissive CORS headers + an OPTIONS preflight
 *     answer. This branch ONLY fires when the Origin is an app origin — every
 *     website request is completely unaffected and falls through to the
 *     original behaviour below.
 *  2. Redirects the former public pages (training/schedule/resources/leadership)
 *     into the member back office at /portal/*.
 *  3. Refreshes the Supabase session and protects /portal routes
 *     (see src/lib/supabase/middleware.ts).
 *
 * These four sections are now members-only. To make one public again, remove
 * it from MOVED_TO_PORTAL below and restore its link in src/data/navigation.ts.
 */
const MOVED_TO_PORTAL: Record<string, string> = {
  "/training": "/portal/training",
  "/schedule": "/portal/schedule",
  "/resources": "/portal/resources",
  "/leadership": "/portal/leadership",
  "/portal/live": "/portal/schedule", // Live Sessions merged into Schedule
};

// Native/installed-app origins that call the API cross-origin (no cookies).
const APP_ORIGINS = new Set([
  "capacitor://localhost",
  "https://localhost",
  "http://localhost",
]);
function corsHeaders(origin: string): Record<string, string> {
  return {
    "access-control-allow-origin": origin,
    "access-control-allow-headers": "authorization, content-type",
    "access-control-allow-methods": "GET, POST, DELETE, OPTIONS",
    "access-control-allow-credentials": "true",
  };
}

export async function middleware(request: NextRequest) {
  const path = request.nextUrl.pathname;

  // External campaign frames get only the public player. Never render the
  // personalized workspace inside another site's frame, even for a host.
  if (request.method === "GET" || request.method === "HEAD") {
    if (path === "/stream/embed") return NextResponse.next();
    if (path === "/stream" || path === "/portal/stream") {
      const dest = request.headers.get("sec-fetch-dest");
      if ((dest === "iframe" || dest === "frame") && request.headers.get("sec-fetch-site") !== "same-origin") {
        const player = request.nextUrl.clone();
        player.pathname = "/stream/embed";
        const redirect = NextResponse.redirect(player);
        redirect.headers.set("Cache-Control", "private, no-store");
        redirect.headers.set("Vary", "Sec-Fetch-Dest, Sec-Fetch-Site");
        return redirect;
      }
      if (path === "/stream" && request.nextUrl.searchParams.get("watch") === "1") return NextResponse.next();
    }
  }

  // 1) App CORS — only for API calls coming from an app origin.
  const origin = request.headers.get("origin") ?? "";
  if (APP_ORIGINS.has(origin) && path.startsWith("/api/")) {
    if (request.method === "OPTIONS") {
      return new NextResponse(null, { status: 204, headers: corsHeaders(origin) });
    }
    const res = await updateSession(request);
    for (const [k, v] of Object.entries(corsHeaders(origin))) res.headers.set(k, v);
    return res;
  }

  // 1b) EVERY OTHER API ROUTE (owner 09-10 speed pass): API handlers authenticate
  // themselves server-side (createClient reads the cookies directly), so running the
  // session refresh here only added a blocking auth round-trip to every API call.
  // Skip straight through — the app-origin CORS branch above is untouched.
  if (path.startsWith("/api/")) {
    return NextResponse.next({ request });
  }

  // 1c) THE FLOOR STANDALONE SITE (owner 09-10: "make the floor a separate site...
  //     another website they login to and it feels like a separate tool/app").
  //     floor.weare1mission.com serves the Floor terminal with its own front door:
  //       floor./       → /floor-app        (the terminal — login required)
  //       floor./login  → /floor-app/login  (Floor-branded sign-in, same accounts)
  //     Every other path on the subdomain (forgot-password, auth callback, assets)
  //     behaves exactly like the main site, so nothing else needs duplicating.
  const host = (request.headers.get("host") ?? "").toLowerCase();
  if (host === "floor.weare1mission.com" || host.startsWith("floor.localhost")) {
    if (path === "/") return await updateSession(request, { rewriteTo: "/floor-app", protect: true });
    if (path === "/login") return await updateSession(request, { rewriteTo: "/floor-app/login" });
  }

  // 2) Redirect moved public pages into the portal.
  const dest = MOVED_TO_PORTAL[path];
  if (dest) {
    const url = request.nextUrl.clone();
    url.pathname = dest;
    return NextResponse.redirect(url);
  }

  // 3) Default: refresh session + protect /portal.
  return await updateSession(request);
}

export const config = {
  matcher: [
    // Skip Next internals and static files; run on everything else.
    "/((?!_next/static|_next/image|favicon.ico|images/|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)",
  ],
  // WHERE THIS RUNS (10-07, corrected 10-08). This runs at whichever edge location is nearest the visitor,
  // and its sign-in check reaches the sign-in service by that location's own network route; one of those
  // routes (the Midwest's) failed for several minutes on 10-07 while the site itself was healthy. A
  // `regions: ["iad1"]` setting was added here to pin it to the site's region — and the request logs
  // after the deploy showed Vercel does not honour it for middleware: the checks still ran from the
  // visitor's nearest location. So it is gone. What protects members from a bad route is the check
  // itself (lib/supabase/middleware.ts, 2c8f066): "could not tell" is no longer read as "signed out".
};
