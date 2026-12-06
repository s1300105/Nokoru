// Nokoru の画面の動き：取り込み中の表示、枠を開ける、部品を置く、1タップの操作、前提文、コピー、お知らせ
(() => {
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];

  /** 画面の下に短いお知らせを出す */
  function toast(message) {
    const box = $(".toasts");
    if (!box || !message) return;
    const el = document.createElement("p");
    el.className = "toast";
    el.textContent = message;
    box.appendChild(el);
    setTimeout(() => el.remove(), 4200);
  }

  async function send(url, body, method = "POST") {
    const res = await fetch(url, {
      method,
      headers: method === "GET" ? {} : { "content-type": "application/json" },
      body: method === "GET" ? undefined : JSON.stringify(body ?? {}),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) throw new Error(data.error || "うまくいきませんでした。もう一度お試しください。");
    return data;
  }

  const nodeIdOfPage = () => Number($(".slots")?.dataset.node || $(".brief")?.dataset.node || 0);
  function record(kind, nodeId, detail) {
    if (!nodeId) return;
    send("/api/events", { kind, nodeId, detail }).catch(() => {});
  }

  // ── 書き換えたあと、ページを読み直さずに中身だけ入れ替える（開けた枠とスクロール位置は保つ） ──
  const revealed = new Set();
  async function refresh() {
    const res = await fetch(location.href, { headers: { "x-soft": "1" } });
    const doc = new DOMParser().parseFromString(await res.text(), "text/html");
    for (const sel of [".tabs", ".hero", "main.content"]) {
      const now = $(sel);
      const next = $(sel, doc);
      if (now && next) now.replaceWith(document.importNode(next, true));
    }
    for (const id of revealed) openSlot(id, false);
    cancelPlacing();
    document.dispatchEvent(new CustomEvent("nokoru:refresh"));
  }

  // ── 取り込み：送信中は二度押しを防ぎ、進み具合の帯を出す ──
  document.addEventListener("submit", (event) => {
    const form = event.target;
    if (!(form instanceof HTMLFormElement)) return;
    if (form.id === "ingest-form") {
      const button = form.querySelector("button[type=submit]");
      form.classList.add("is-busy");
      if (button) {
        button.disabled = true;
        button.classList.add("is-busy");
        const label = button.querySelector(".label");
        if (label) label.textContent = "取り込んでいます…";
      }
      form.querySelector(".progress")?.removeAttribute("hidden");
      form.querySelector(".status")?.removeAttribute("hidden");
      form.querySelector("textarea")?.setAttribute("readonly", "");
      return;
    }
    // data-api のフォームは JSON で送って、中身を入れ替える
    if (form.dataset.api) {
      event.preventDefault();
      const body = { ...JSON.parse(form.dataset.extra || "{}"), ...Object.fromEntries(new FormData(form)) };
      const button = form.querySelector("button[type=submit]");
      if (button) button.disabled = true;
      send(form.dataset.api, body)
        .then(async () => {
          toast(form.dataset.done);
          await refresh();
        })
        .catch((err) => {
          toast(err.message);
          if (button) button.disabled = false;
        });
    }
  });

  // ── 枠を開ける（考えてから開ける） ──
  function openSlot(slotId, log = true) {
    const slot = $(`.slot[data-slot="${slotId}"]`);
    if (!slot) return;
    const list = slot.querySelector(".parts");
    const btn = slot.querySelector(".reveal");
    if (!list || !btn) return;
    list.hidden = false;
    btn.hidden = true;
    btn.setAttribute("aria-expanded", "true");
    slot.classList.add("is-open");
    if (log && !revealed.has(slotId)) record("slot_reveal", nodeIdOfPage(), { slot: slotId });
    revealed.add(slotId);
  }

  // ── 置く：部品を選んでから、枠の「ここに置く」をタップ ──
  let placing = null; // { partId, canUnplace, from }
  function startPlacing(btn, canUnplace) {
    const id = Number(btn.dataset.part);
    if (placing && placing.partId === id) return cancelPlacing();
    cancelPlacing();
    placing = { partId: id, canUnplace };
    btn.setAttribute("aria-pressed", "true");
    btn.classList.add("is-picked");
    $(".slots")?.classList.add("is-placing");
    $$(".place-here").forEach((b) => (b.hidden = false));
    const bar = document.createElement("div");
    bar.className = "place-bar";
    bar.setAttribute("role", "status");
    const text = document.createElement("p");
    text.textContent = "入れる枠の「ここに置く」をタップしてください";
    bar.appendChild(text);
    if (canUnplace) {
      const back = document.createElement("button");
      back.type = "button";
      back.className = "pb-back";
      back.textContent = "未整理に戻す";
      bar.appendChild(back);
    }
    const stop = document.createElement("button");
    stop.type = "button";
    stop.className = "pb-cancel";
    stop.textContent = "やめる";
    bar.appendChild(stop);
    document.body.appendChild(bar);
  }
  function cancelPlacing() {
    placing = null;
    $$(".tile[aria-pressed='true'], .part-move.is-picked").forEach((b) => {
      b.setAttribute("aria-pressed", "false");
      b.classList.remove("is-picked");
    });
    $(".slots")?.classList.remove("is-placing");
    $$(".place-here").forEach((b) => (b.hidden = true));
    $(".place-bar")?.remove();
  }
  async function place(to) {
    if (!placing) return;
    const { partId } = placing;
    try {
      await send(`/api/parts/${partId}/place`, to ? { nodeId: Number(to.node), slot: to.slot } : { nodeId: null });
      if (to) {
        revealed.add(to.slot);
        toast(`「${to.label}」に置きました`);
      } else toast("未整理に戻しました");
      await refresh();
    } catch (err) {
      toast(err.message);
    }
  }
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && placing) cancelPlacing();
  });

  // ── クリック ──
  document.addEventListener("click", async (event) => {
    const target = event.target instanceof Element ? event.target.closest("button") : null;
    if (!target) return;

    if (target.matches(".reveal")) return openSlot(target.dataset.reveal);
    if (target.matches(".reveal-all")) return $$(".slot .reveal").forEach((b) => openSlot(b.dataset.reveal));
    if (target.matches(".tile")) return startPlacing(target, false);
    if (target.matches(".part-move")) return startPlacing(target, target.dataset.hasAi === "1");
    if (target.matches(".place-here")) {
      const label = target.closest(".slot")?.querySelector("h3")?.firstChild?.textContent?.trim() || "";
      return place({ node: target.dataset.node, slot: target.dataset.slot, label });
    }
    if (target.matches(".pb-back")) return place(null);
    if (target.matches(".pb-cancel")) return cancelPlacing();

    if (target.matches(".copy-btn")) {
      const from = target.dataset.copyFrom ? $(target.dataset.copyFrom) : null;
      const text = from ? from.value : target.dataset.copy || "";
      try {
        await navigator.clipboard.writeText(text);
      } catch {
        // クリップボードが使えないときは、選んだ状態にして手でコピーしてもらう
        if (from) {
          from.focus();
          from.select();
          document.execCommand?.("copy");
        }
      }
      toast(target.dataset.event === "brief_copy" ? "前提文をコピーしました。AIとの会話の最初に貼ってください。" : "コピーしました");
      if (target.dataset.event) record(target.dataset.event, Number(target.dataset.node) || nodeIdOfPage(), {});
      return;
    }

    // 1タップの操作（星、おまかせ、線の種類、「違う」の印など）
    if (target.dataset.post) {
      target.disabled = true;
      try {
        const res = await send(target.dataset.post, JSON.parse(target.dataset.body || "{}"));
        toast(target.dataset.done || messageFor(target.dataset.post, res));
        await refresh();
      } catch (err) {
        toast(err.message);
        target.disabled = false;
      }
    }
  });

  function messageFor(url, res) {
    if (url.endsWith("/star")) {
      if (!res.starred) return "星を外しました";
      return res.moved ? `星を付けました。AIが置いた${res.moved}個の部品を未整理に戻したので、自分で組んでみてください。` : "星を付けました";
    }
    if (url.endsWith("/flag")) return res.flagged ? "違うと印を付けました" : "印を外しました";
    if (url.endsWith("/auto")) return `${res.placed}個をAIの組み方で置きました`;
    return "";
  }

  // ── 前提文：出す範囲を変えたら作り直す（関係するノードは決まった数まで） ──
  document.addEventListener("change", async (event) => {
    const input = event.target;
    if (!(input instanceof HTMLInputElement) || !input.closest(".brief")) return;
    const box = input.closest(".brief");
    const group = input.closest("fieldset");
    const max = Number(group?.dataset.max || 0);
    if (max && input.checked && $$("input:checked", group).length > max) {
      input.checked = false;
      toast(`関係するノードは${max}つまでにしています（渡しすぎないため）`);
      return;
    }
    const sections = $$("input[name=section]:checked", box).map((i) => i.value).join(",");
    const related = $$("input[name=related]:checked", box).map((i) => i.value).join(",");
    try {
      const res = await send(`/api/nodes/${box.dataset.node}/brief?sections=${sections}&related=${related}`, null, "GET");
      $(".brief-text", box).value = res.text;
    } catch (err) {
      toast(err.message);
    }
  });

  // ページ内リンク（#kit など）で来たら、その場所を少し強調する
  if (location.hash === "#kit") $("#kit")?.classList.add("is-flash");
})();
