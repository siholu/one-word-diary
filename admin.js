"use strict";
const $ = id => document.getElementById(id);
let busy = false;

function status(message = "", error = false) {
  $("status").textContent = message;
  $("status").dataset.error = String(error);
  $("status").hidden = !message;
}

async function request(path, payload) {
  const options = payload === undefined ? {} : {
    method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify(payload)
  };
  const response = await fetch("/api/" + path, options);
  const result = await response.json();
  if (!response.ok) {
    const error = new Error(result.error);
    error.status = response.status;
    throw error;
  }
  return result;
}

function element(tag, text, className) {
  const node = document.createElement(tag);
  node.textContent = text;
  if (className) node.className = className;
  return node;
}

function render(users) {
  const list = $("users");
  list.replaceChildren();
  if (!users.length) list.append(element("p", "暂无用户。", "muted"));
  for (const account of users) {
    const row = element("div", "", "row user-row");
    row.append(element("span", account.user));
    if (account.readonly) {
      row.append(element("span", "只读，等待本人确认", "metadata"));
    } else {
      const remove = element("button", "删除用户", "danger secondary");
      remove.type = "button";
      remove.onclick = () => {
        if (!confirm("将 " + account.user + " 设为只读？该用户仍可登录、查看和备份。")) return;
        run(async () => {
          await request("admin/retire", {user: account.user});
          await load();
          status("账号已设为只读。");
        });
      };
      row.append(remove);
    }
    list.append(row);
  }
}

function showSignIn(authenticated = false) {
  $("sign-in").hidden = false;
  $("management").hidden = true;
  $("users").replaceChildren();
  $("logout").hidden = !authenticated;
}

async function load() {
  try {
    const result = await request("admin/users");
    render(result.users);
    $("sign-in").hidden = true;
    $("management").hidden = false;
    $("logout").hidden = false;
  } catch (error) {
    showSignIn(error.status === 403);
    if (error.status !== 401) throw error;
  }
}

async function run(action) {
  if (busy) return;
  busy = true;
  status();
  for (const button of document.querySelectorAll("button")) button.disabled = true;
  try { await action(); }
  catch (error) {
    if (error.status === 401 && !$("management").hidden) showSignIn();
    status(error.message, true);
  } finally {
    busy = false;
    for (const button of document.querySelectorAll("button")) button.disabled = false;
  }
}

$("sign-in-form").onsubmit = event => {
  event.preventDefault();
  const form = event.currentTarget;
  const credentials = Object.fromEntries(new FormData(form));
  run(async () => {
    try { await request("login", credentials); }
    finally { form.elements.password.value = ""; }
    await load();
  });
};
$("add-form").onsubmit = event => {
  event.preventDefault();
  const form = event.currentTarget;
  const account = Object.fromEntries(new FormData(form));
  run(async () => {
    try { await request("admin/add", account); }
    finally { form.elements.password.value = ""; }
    form.reset();
    await load();
    status("用户已创建。");
  });
};
$("logout").onclick = () => run(async () => {
  await request("logout", {});
  showSignIn();
});
load().catch(error => status(error.message, true));
