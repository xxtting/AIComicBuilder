"use client";

import { useEffect } from "react";

const STORAGE_KEY = "ai_comic_uid";
const COOKIE_NAME = "ai_comic_uid";

/**
 * Keeps ONE user id.
 *
 * The proxy sets a random ai_comic_uid cookie on the first request, and
 * localStorage holds the id the user's data actually belongs to. Syncing
 * cookie → localStorage blindly made the app switch identity: the random
 * cookie id won, and every project, task and clip of the real user
 * disappeared from the boards.
 *
 * Rule now: whoever already has an id keeps it, and the other side is
 * updated to match.
 */
export function FingerprintProvider({
  children,
}: {
  children: React.ReactNode;
}) {
  useEffect(() => {
    const cookieUid = document.cookie
      .split("; ")
      .find((c) => c.startsWith(`${COOKIE_NAME}=`))
      ?.split("=")[1];
    const storedUid = localStorage.getItem(STORAGE_KEY);

    if (!storedUid && cookieUid) {
      // First visit: adopt the id the proxy handed out.
      localStorage.setItem(STORAGE_KEY, cookieUid);
      return;
    }

    if (storedUid && cookieUid && storedUid !== cookieUid) {
      // localStorage already holds the real id — make the cookie match it,
      // otherwise the server keeps querying with the stale one.
      document.cookie = `${COOKIE_NAME}=${storedUid}; path=/; max-age=${365 * 24 * 60 * 60}; samesite=lax`;
    }
  }, []);

  return <>{children}</>;
}
