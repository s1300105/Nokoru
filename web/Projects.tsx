import { useEffect, useRef, useState } from "preact/hooks";
import { api, setProject, type Project } from "./api";
import { InviteDialog } from "./Login";
import { Tip, toast } from "./ui";
import { t } from "./i18n";

let nameP: Promise<string> | null = null;
/** 今のプロジェクトの名前（共有の棚・出したものの画面の上に出す）。プロジェクトを切り替えると読み込み直すので、1回読めば足りる */
export function useProjectName(): string {
  const [name, setName] = useState("");
  useEffect(() => {
    (nameP ??= api.get<{ current: number; projects: Project[] }>("/api/projects").then((d) => d.projects.find((p) => p.id === d.current)?.name ?? ""))
      .then(setName)
      // 読めなかったら、次に開いたときにもう一度読む
      .catch(() => void (nameP = null));
  }, []);
  return name;
}

/** グループのホームに置く、プロジェクトの切り替え（と、新しいプロジェクトを作る） */
export function ProjectSwitch() {
  const [data, setData] = useState<{ current: number; projects: Project[]; auth?: boolean } | null>(null);
  const [inv, setInv] = useState(false);
  const [open, setOpen] = useState(false);
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState("");
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    api
      .get<{ current: number; projects: Project[]; auth?: boolean }>("/api/projects")
      .then(setData)
      .catch((e: Error) => toast(e.message));
  }, []);
  // 外を押したら閉じる
  useEffect(() => {
    if (!open) return;
    const on = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) {
        setOpen(false);
        setAdding(false);
      }
    };
    document.addEventListener("pointerdown", on);
    return () => document.removeEventListener("pointerdown", on);
  }, [open]);
  if (!data) return null;
  const cur = data.projects.find((p) => p.id === data.current);
  const make = async () => {
    try {
      const { id } = await api.post<{ id: number }>("/api/projects", { name });
      setProject(id, "/g");
    } catch (e) {
      toast((e as Error).message);
    }
  };
  return (
    <div class="pj" ref={box} onClick={(e) => e.stopPropagation()}>
      <Tip text={t("プロジェクトを切り替える")} down off={open}>
        <button type="button" class="pjb" aria-haspopup="menu" aria-expanded={open} aria-label={t("プロジェクト：{0}（切り替える）", cur?.name ?? "")} onClick={() => setOpen(!open)}>
          <span class="pjn">{cur?.name}</span>
          <svg width="10" height="6" viewBox="0 0 10 6" aria-hidden="true">
            <path d="M1 1l4 4 4-4" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" />
          </svg>
        </button>
      </Tip>
      {open && (
        <div class="menu pjm" role="menu" aria-label={t("プロジェクト")}>
          {data.projects.map((p) => (
            <button
              key={p.id}
              type="button"
              role="menuitem"
              aria-current={p.id === data.current ? "true" : undefined}
              class={p.id === data.current ? "on" : undefined}
              onClick={() => (p.id === data.current ? setOpen(false) : setProject(p.id, "/g"))}
            >
              {p.name}
            </button>
          ))}
          {data.auth && cur && (
            <button
              type="button"
              role="menuitem"
              class="an"
              onClick={() => {
                setOpen(false);
                setInv(true);
              }}
            >
              {t("招待リンク")}
            </button>
          )}
          {adding ? (
            <form
              class="pjf"
              onSubmit={(e) => {
                e.preventDefault();
                void make();
              }}
            >
              <input type="text" value={name} maxLength={40} placeholder={t("プロジェクトの名前")} aria-label={t("プロジェクトの名前")} ref={(el) => el?.focus()} onInput={(e) => setName(e.currentTarget.value)} />
              <button type="submit" class="an" disabled={!name.trim()}>
                {t("作る")}
              </button>
            </form>
          ) : (
            <button type="button" role="menuitem" class="an" onClick={() => setAdding(true)}>
              {t("＋ 新しいプロジェクト")}
            </button>
          )}
        </div>
      )}
      {inv && cur && <InviteDialog project={cur.id} name={cur.name} onClose={() => setInv(false)} />}
    </div>
  );
}
