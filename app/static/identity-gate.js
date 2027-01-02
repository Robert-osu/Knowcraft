(() => {
  "use strict";
  const API = "/api/identity";
  const SESSION_COOKIE = "knowcraft_session";
  const CSRF_COOKIE = "knowcraft_csrf";
  const root = document.createElement("div");
  root.id = "knowcraft-identity-root";
  root.innerHTML = [
    '<button id="identity-account-button" class="identity-account-button" type="button">Аккаунт</button>',
    '<section id="identity-gate" class="identity-gate" hidden aria-modal="true" role="dialog" aria-labelledby="identity-title">',
    ' <div class="identity-card"><div class="identity-brand">KNOWCRAFT</div><h1 id="identity-title">Твой аккаунт</h1>',
    ' <p class="identity-description">Один аккаунт — один игровой персонаж. Почта необязательна.</p>',
    ' <div class="identity-tabs"><button type="button" data-identity-view="login" class="active">Войти</button><button type="button" data-identity-view="register">Регистрация</button></div>',
    ' <form id="identity-login-form" class="identity-form">',
    '  <label>Никнейм<input name="nickname" minlength="3" maxlength="24" autocomplete="username" required></label>',
    '  <label>Пароль<input name="password" type="password" minlength="12" maxlength="128" autocomplete="current-password" required></label>',
    '  <button class="identity-primary" type="submit">Войти</button><button class="identity-link" type="button" data-identity-view="forgot">Забыли пароль?</button>',
    ' </form>',
    ' <form id="identity-register-form" class="identity-form" hidden>',
    '  <label>Никнейм<input name="nickname" minlength="3" maxlength="24" autocomplete="username" required></label>',
    '  <label>Пароль<input name="password" type="password" minlength="12" maxlength="128" autocomplete="new-password" required></label>',
    '  <label>Email <span>(необязательно)</span><input name="email" type="email" maxlength="320" autocomplete="email" placeholder="Для восстановления доступа"></label>',
    '  <button class="identity-primary" type="submit">Создать аккаунт</button><p class="identity-hint">Минимум 12 символов в пароле. Без email аккаунт работает полноценно.</p>',
    ' </form>',
    ' <form id="identity-forgot-form" class="identity-form" hidden>',
    '  <label>Подтверждённый email<input name="email" type="email" maxlength="320" autocomplete="email" required></label>',
    '  <button class="identity-primary" type="submit">Отправить ссылку</button><button class="identity-link" type="button" data-identity-view="login">Назад ко входу</button>',
    ' </form>',
    ' <form id="identity-reset-form" class="identity-form" hidden>',
    '  <label>Новый пароль<input name="password" type="password" minlength="12" maxlength="128" autocomplete="new-password" required></label>',
    '  <button class="identity-primary" type="submit">Сохранить пароль</button>',
    ' </form><p id="identity-message" class="identity-message" role="status" aria-live="polite"></p></div></section>',
    '<section id="identity-panel" class="identity-panel" hidden>',
    ' <div class="identity-panel-head"><strong id="identity-panel-name"></strong><button type="button" id="identity-panel-close" aria-label="Закрыть">×</button></div>',
    ' <p id="identity-panel-player" class="identity-hint"></p><p id="identity-panel-email" class="identity-hint"></p>',
    ' <form id="identity-email-form" class="identity-form"><label>Добавить или изменить email<input name="email" type="email" maxlength="320" autocomplete="email" required></label><button class="identity-primary" type="submit">Сохранить email</button></form>',
    ' <button id="identity-logout" class="identity-link" type="button">Выйти из аккаунта</button><p id="identity-panel-message" class="identity-message" role="status"></p>',
    '</section>'
  ].join("");
  document.body.append(root);

  const $ = id => document.getElementById(id);
  const gate = $("identity-gate"), panel = $("identity-panel");
  const message = $("identity-message");
  let account = null, resetToken = null;

  function cookie(name) {
    const prefix = name + "=";
    const item = document.cookie.split("; ").find(value => value.startsWith(prefix));
    return item ? decodeURIComponent(item.slice(prefix.length)) : "";
  }

  async function request(path, payload, csrf = false) {
    const headers = { "Content-Type": "application/json" };
    if (csrf) headers["X-CSRF-Token"] = cookie(CSRF_COOKIE);
    const response = await fetch(API + path, {
      method: payload === undefined ? "GET" : "POST",
      credentials: "same-origin", headers,
      ...(payload === undefined ? {} : { body: JSON.stringify(payload) })
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.detail || "Не удалось выполнить запрос");
    return data;
  }

  function showMessage(text, isError = false) {
    message.textContent = text;
    message.classList.toggle("error", isError);
  }
  function showPanelMessage(text, isError = false) {
    $("identity-panel-message").textContent = text;
    $("identity-panel-message").classList.toggle("error", isError);
  }
  function selectView(view) {
    ["login", "register", "forgot", "reset"].forEach(name => {
      $("identity-" + name + "-form").hidden = name !== view;
    });
    gate.querySelectorAll("[data-identity-view]").forEach(button => {
      button.classList.toggle("active", button.dataset.identityView === view);
    });
    $("identity-title").textContent = view === "register" ? "Создать аккаунт"
      : view === "forgot" ? "Восстановление доступа"
      : view === "reset" ? "Новый пароль" : "Твой аккаунт";
    showMessage("");
  }
  function openGate(view = "login") {
    panel.hidden = true;
    gate.hidden = false;
    selectView(view);
  }
  function closeGate() { gate.hidden = true; }

  function renderAccount() {
    const button = $("identity-account-button");
    button.textContent = account ? account.nickname : "Аккаунт";
    button.classList.toggle("authenticated", Boolean(account));
    if (account) {
      $("identity-panel-name").textContent = account.nickname;
      $("identity-panel-player").textContent = "Игрок: " + account.player_id;
      $("identity-panel-email").textContent = account.email
        ? account.email + (account.email_verified ? " · подтверждён" : " · не подтверждён")
        : "Email не добавлен";
      $("identity-email-form").elements.email.value = account.email || "";
    }
  }
  async function refreshAccount() {
    account = await request("/me");
    renderAccount();
    closeGate();
    window.dispatchEvent(new CustomEvent("knowcraft:identity-ready", {
      detail: { playerId: account.player_id }
    }));
    return account;
  }
  async function authenticate(path, payload) {
    await request(path, payload);
    await refreshAccount();
    panel.hidden = true;
  }

  root.addEventListener("click", event => {
    const viewButton = event.target.closest("[data-identity-view]");
    if (viewButton) { selectView(viewButton.dataset.identityView); return; }
    if (event.target.id === "identity-account-button") {
      if (!account) openGate("login");
      else panel.hidden = !panel.hidden;
    }
    if (event.target.id === "identity-panel-close") panel.hidden = true;
  });

  $("identity-login-form").addEventListener("submit", async event => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    try { await authenticate("/login", { nickname: form.get("nickname"), password: form.get("password") }); }
    catch (error) { showMessage(error.message, true); }
  });
  $("identity-register-form").addEventListener("submit", async event => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const payload = { nickname: form.get("nickname"), password: form.get("password") };
    const email = String(form.get("email") || "").trim();
    if (email) payload.email = email;
    try {
      await authenticate("/register", payload);
      panel.hidden = false;
      showPanelMessage("Аккаунт создан. Добро пожаловать!");
    } catch (error) { showMessage(error.message, true); }
  });
  $("identity-forgot-form").addEventListener("submit", async event => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    try {
      const result = await request("/password/forgot", { email: form.get("email") });
      showMessage(result.message || "Если адрес подтверждён, письмо отправлено.");
    } catch (error) { showMessage(error.message, true); }
  });
  $("identity-reset-form").addEventListener("submit", async event => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    try {
      await request("/password/reset", { token: resetToken, password: form.get("password") });
      resetToken = null;
      history.replaceState(null, "", location.pathname + location.search);
      selectView("login");
      showMessage("Пароль изменён. Теперь войди с новым паролем.");
    } catch (error) { showMessage(error.message, true); }
  });
  $("identity-email-form").addEventListener("submit", async event => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    try {
      await request("/email", { email: form.get("email") }, true);
      await refreshAccount();
      showPanelMessage("Email сохранён. Для восстановления нужно подтвердить адрес.");
    } catch (error) { showPanelMessage(error.message, true); }
  });
  $("identity-logout").addEventListener("click", async () => {
    try {
      await request("/logout", {}, true);
      account = null; panel.hidden = true; renderAccount(); openGate("login");
      window.dispatchEvent(new Event("knowcraft:identity-logout"));
    } catch (error) { showPanelMessage(error.message, true); }
  });

  async function handleEmailAction() {
    const fragment = new URLSearchParams(location.hash.slice(1));
    const action = fragment.get("identity_action"), token = fragment.get("token");
    if (!action || !token) return;
    if (action === "verify-email") {
      try {
        await request("/email/verify", { token });
        history.replaceState(null, "", location.pathname + location.search);
        await refreshAccount().catch(() => null);
        if (account) {
          renderAccount();
          panel.hidden = false;
          showPanelMessage("Email подтверждён. Теперь его можно использовать для восстановления доступа.");
        } else {
          openGate("login");
          showMessage("Email подтверждён. Теперь его можно использовать для восстановления доступа.");
        }
      } catch (error) {
        history.replaceState(null, "", location.pathname + location.search);
        openGate("login"); showMessage(error.message, true);
      }
    } else if (action === "reset-password") {
      resetToken = token;
      history.replaceState(null, "", location.pathname + location.search);
      openGate("reset");
    }
  }

  window.KnowcraftIdentity = Object.freeze({
    isAuthenticated: () => Boolean(account),
    getAccount: () => account ? { ...account } : null
  });

  (async () => {
    try { await refreshAccount(); }
    catch (error) {
      if (/401|сессия|вход в аккаунт/i.test(error.message)) openGate("login");
      else console.warn("[Knowcraft identity] Account service is not ready:", error.message);
    }
    await handleEmailAction();
  })();
})();
