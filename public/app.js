// Nokoru の画面の小さな動き（送信中の表示、答えを開く、自己採点、「違う」の印、お知らせ）
(() => {
  const CHECK = '<svg class="icon" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>';
  const X = '<svg class="icon" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>';

  /** 画面の下に短いお知らせを出す */
  function toast(message) {
    const box = document.querySelector(".toasts");
    if (!box) return;
    const el = document.createElement("p");
    el.className = "toast";
    el.textContent = message;
    box.appendChild(el);
    setTimeout(() => el.remove(), 4000);
  }

  // 取り込み：送信中は二度押しを防ぎ、進み具合の帯を出す
  const form = document.getElementById("ingest-form");
  if (form) {
    form.addEventListener("submit", () => {
      const button = form.querySelector("button[type=submit]");
      const label = button && button.querySelector(".label");
      form.classList.add("is-busy");
      if (button) {
        button.disabled = true;
        button.classList.add("is-busy");
      }
      if (label) label.textContent = "まとめています…";
      form.querySelector(".progress")?.removeAttribute("hidden");
      form.querySelector(".status")?.removeAttribute("hidden");
      form.querySelector("textarea")?.setAttribute("readonly", "");
    });
  }

  document.addEventListener("click", async (event) => {
    const target = event.target instanceof Element ? event.target.closest("button") : null;
    if (!target) return;

    // 答えを開く
    if (target.matches(".reveal")) {
      const card = target.closest(".card");
      const answer = card && card.querySelector(".answer");
      if (answer) answer.hidden = false;
      target.hidden = true;
      answer?.querySelector(".grade button")?.focus({ preventScroll: true });
      return;
    }

    // 覚えていた / 忘れていた
    if (target.matches(".grade button[data-result]")) {
      const card = target.closest(".card");
      const grade = target.closest(".grade");
      if (!card || !grade) return;
      const result = target.dataset.result;
      grade.querySelectorAll("button").forEach((b) => (b.disabled = true));
      try {
        const res = await fetch(`/api/questions/${card.dataset.qid}/review`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ result }),
        });
        if (!res.ok) throw new Error(String(res.status));
        const ok = result === "remembered";
        const done = document.createElement("p");
        done.className = `graded ${ok ? "ok" : "ng"}`;
        done.setAttribute("role", "status");
        done.innerHTML = ok ? CHECK : X;
        done.append(ok ? "覚えていた、と記録しました" : "忘れていた、と記録しました");
        grade.replaceChildren(done);
      } catch {
        grade.querySelectorAll("button").forEach((b) => (b.disabled = false));
        toast("記録できませんでした。もう一度お試しください。");
      }
      return;
    }

    // このまとめは違う
    if (target.matches(".flag-btn")) {
      target.disabled = true;
      try {
        const res = await fetch(`/api/conversations/${target.dataset.cid}/flag`, { method: "POST" });
        if (!res.ok) throw new Error(String(res.status));
        const { flagged } = await res.json();
        target.setAttribute("aria-pressed", flagged ? "true" : "false");
        const label = target.querySelector("span");
        if (label) label.textContent = flagged ? "印を外す" : "このまとめは違う";
        target.closest(".conv")?.classList.toggle("is-flagged", flagged);
        toast(flagged ? "違うと印を付けました。" : "印を外しました。");
      } catch {
        toast("印を付けられませんでした。もう一度お試しください。");
      } finally {
        target.disabled = false;
      }
    }
  });
})();
