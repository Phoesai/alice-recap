import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getAuthContext } from "@/lib/auth";

export const dynamic = "force-dynamic";

export default async function RootPage() {
  const incomingHeaders = await headers();
  const cookieHeader = incomingHeaders.get("cookie") ?? "";
  const authRequest = new Request("http://localhost/", {
    headers: { cookie: cookieHeader },
  });

  let signedIn = false;
  try {
    signedIn = Boolean(await getAuthContext(authRequest));
  } catch {
    // Treat an uncheckable session as signed out; auth APIs report DB errors explicitly.
  }

  redirect(signedIn ? "/studio" : "/login");
}
