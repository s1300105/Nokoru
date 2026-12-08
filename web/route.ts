import { useEffect, useState } from "preact/hooks";

export interface Route {
  path: string[];
  q: URLSearchParams;
}

function readRoute(): Route {
  const h = location.hash.replace(/^#/, "") || "/";
  const [p, qs] = h.split("?");
  return { path: (p ?? "/").split("/").filter(Boolean), q: new URLSearchParams(qs ?? "") };
}

/** 画面を移る。replace のときは履歴に残さない */
export function go(to: string, replace = false): void {
  const h = to.startsWith("#") ? to : `#${to}`;
  if (replace) {
    history.replaceState(null, "", h);
    window.dispatchEvent(new HashChangeEvent("hashchange"));
  } else location.hash = h.slice(1);
}

export function useRoute(): Route {
  const [r, setR] = useState(readRoute);
  useEffect(() => {
    const on = () => setR(readRoute());
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  return r;
}
