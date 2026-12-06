// Nokoru の画面の小さな動き（答えを開く、自己採点、「違う」の印、送信中の表示）
(() => {
  const form = document.getElementById("ingest-form");
  if (form) {
    form.addEventListener("submit", () => {
      const button = form.querySelector("button[type=submit]");
      const status = form.querySelector(".status");
      if (button) {
        button.disabled = true;
        button.textContent = "まとめています…";
      }
      if (status) status.hidden = false;
    });
  }

  document.addEventListener("click", async (event) => {
    const target = event.target;
    if (!(target instanceof HTMLElement)) return;

    // 答えを開く
    if (target.matches(".reveal")) {
      const card = target.closest(".card");
      const answer = card && card.querySelector(".answer");
      if (answer) answer.hidden = false;
      target.hidden = true;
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
        grade.innerHTML = "";
        const done = document.createElement("p");
        done.className = "graded";
        done.textContent = result === "remembered" ? "記録しました：覚えていた" : "記録しました：忘れていた";
        grade.appendChild(done);
      } catch {
        grade.querySelectorAll("button").forEach((b) => (b.disabled = false));
        alert("記録できませんでした。もう一度お試しください。");
      }
      return;
    }

    // このまとめは違う
    if (target.matches("button.flag")) {
      target.disabled = true;
      try {
        const res = await fetch(`/api/conversations/${target.dataset.cid}/flag`, { method: "POST" });
        if (!res.ok) throw new Error(String(res.status));
        const { flagged } = await res.json();
        target.setAttribute("aria-pressed", flagged ? "true" : "false");
        target.textContent = flagged ? "「違う」の印を外す" : "このまとめは違う";
        target.closest(".conv")?.classList.toggle("flagged", flagged);
      } catch {
        alert("印を付けられませんでした。もう一度お試しください。");
      } finally {
        target.disabled = false;
      }
    }
  });
})();
