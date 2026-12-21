import { NextRequest, NextResponse } from "next/server";

// Shared-password gate for the deployed app only. Local runs (dev or
// `next start`) skip auth entirely; on Vercel, APP_PASSWORD must be set.
export function proxy(req: NextRequest) {
  const password = process.env.VERCEL ? process.env.APP_PASSWORD : undefined;
  if (!password) return NextResponse.next();

  const { pathname } = req.nextUrl;
  if (
    pathname === "/login" ||
    pathname.startsWith("/_next") ||
    pathname === "/favicon.ico" ||
    /\.[a-z0-9]+$/i.test(pathname) // static files (recipe images, etc.)
  ) {
    return NextResponse.next();
  }

  if (req.cookies.get("mealime_auth")?.value === password) {
    return NextResponse.next();
  }
  const url = req.nextUrl.clone();
  url.pathname = "/login";
  url.search = "";
  return NextResponse.redirect(url);
}

export const config = {
  matcher: ["/((?!_next).*)"],
};
