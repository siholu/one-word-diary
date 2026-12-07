"use strict";
const $ = id => document.getElementById(id);
const note = $("note");
let day, entries = [], editingDay, photos = [], savedContext = {}, busy = false;
let contextPromise = null;
let sampledAt = 0;
let readonly = false;
let screen;
let monthGroups = [];
let activeMonth;
let selectedMonthScroll = null;
let monthFrame = 0;
const compactArchive = window.matchMedia("(max-width: 680px)");

function show(name) {
  screen = name;
  document.querySelector("main").classList.toggle("archive-with-index", name === "archive" && monthGroups.length > 0);
  for (const part of ["login", "editor", "archive", "retired"]) $(part).hidden = part !== name;
  $("nav").hidden = name === "login";
  for (const [id, page] of [["write", "editor"], ["browse", "archive"]]) {
    if (name === page || (name === "retired" && page === "editor")) $(id).setAttribute("aria-current", "page");
    else $(id).removeAttribute("aria-current");
  }
}

function status(message = "", error = false) {
  $("status").textContent = message;
  $("status").dataset.error = String(error);
  $("status").hidden = !message;
}

async function api(path, payload, signal) {
  const options = payload === undefined ? {} : {
    method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify(payload)
  };
  const response = await fetch("/api/" + path, {...options, signal});
  const result = await response.json();
  if (!response.ok) {
    if (response.status === 401 && path !== "login") {
      clearPrivateData();
      show("login");
    }
    const error = new Error(result.error);
    error.status = response.status;
    throw error;
  }
  return result;
}

function dateLabel(value) {
  const [year, month, date] = value.split("-").map(Number);
  return year + "年" + month + "月" + date + "日";
}

function contextLabel({place, weather}, fallback) {
  return [place, weather].filter(Boolean).join(" · ") || fallback;
}

function position() {
  return new Promise(resolve => {
    if (!window.isSecureContext || !navigator.geolocation) return resolve(null);
    const timer = setTimeout(() => resolve(null), 7000);
    const finish = value => {
      clearTimeout(timer);
      resolve(value);
    };
    try {
      navigator.geolocation.getCurrentPosition(
        ({coords}) => finish(coords), () => finish(null),
        {timeout: 6500, maximumAge: 0}
      );
    } catch {
      finish(null);
    }
  });
}

async function withinTimeout(request) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5500);
  try { return await request(controller.signal); }
  catch { return null; }
  finally { clearTimeout(timer); }
}

function coordinatePair(value) {
  if (!Number.isFinite(value?.latitude) || !Number.isFinite(value?.longitude)) return null;
  return {latitude: Number(value.latitude.toFixed(2)), longitude: Number(value.longitude.toFixed(2))};
}

function readAddress(coords) {
  const query = new URLSearchParams({...coords, localityLanguage: "zh"});
  return withinTimeout(async signal => {
    const response = await fetch("https://api.bigdatacloud.net/data/reverse-geocode-client?" + query,
      {signal, credentials: "omit"});
    return response.ok ? response.json() : null;
  });
}

function formatWeather(current) {
  if (!Number.isFinite(current?.temperature_2m)) return "";
  const code = current.weather_code;
  const temperature = Math.round(current.temperature_2m) + " ℃";
  if (!Number.isFinite(code)) return temperature;
  const label = code === 0 ? "晴" : code < 4 ? "多云" : code < 50 ? "雾" :
    code >= 95 ? "雷雨" : (code >= 71 && code <= 77) || code >= 85 ? "雪" : "雨";
  return label + " " + temperature;
}

async function locate() {
  const device = coordinatePair(await position());
  const addressRequest = readAddress(device);
  const approximate = device ? null : await addressRequest;
  const coords = device || coordinatePair(approximate);
  if (!coords) return {};
  const [address, context] = await Promise.all([
    addressRequest, withinTimeout(signal => api("context", coords, signal))
  ]);
  const {principalSubdivision, city, locality} = address || {};
  let place = [...new Set([principalSubdivision, city, locality].filter(Boolean))].join(" ") || context?.place || "";
  if (place && !device) place += "（网络估算）";
  return {place: place.slice(0, 180), weather: formatWeather(context?.current), approximate: !device};
}

function refreshContext() {
  const editing = editingDay;
  $("context").textContent = contextLabel(savedContext, "正在获取地点和天气…");
  sampledAt = Date.now();
  const request = locate();
  contextPromise = request;
  request.then(result => {
    if (editing === editingDay && request === contextPromise) {
      const values = {place: result.place || savedContext.place, weather: result.weather || savedContext.weather};
      $("context").textContent = contextLabel(values, "暂未获取地点和天气");
    }
  });
  return request;
}

function make(tag, value, className) {
  const element = document.createElement(tag);
  if (value) element.textContent = value;
  if (className) element.className = className;
  return element;
}

function gallery(container, items, editable) {
  container.replaceChildren();
  items.forEach((source, index) => {
    const figure = make("figure");
    const image = make("img");
    image.alt = "日记图片 " + (index + 1);
    image.src = source;
    figure.append(image);
    if (editable) {
      const remove = make("button", "移除图片", "danger");
      remove.type = "button";
      remove.disabled = busy;
      remove.onclick = () => { photos.splice(index, 1); renderPhotos(); };
      figure.append(remove);
    }
    container.append(figure);
  });
}

function renderPhotos() {
  $("photos").classList.add("editor-photos");
  gallery($("photos"), photos, true);
}

async function openEditor() {
  if (readonly) {
    show("retired");
    return;
  }
  const entry = entries.some(item => item.day === day) ? await api("entry/" + day) : null;
  editingDay = day;
  savedContext = entry || {};
  $("editor-day").textContent = dateLabel(day);
  note.value = entry?.note || "";
  photos = entry?.pictures || [];
  renderPhotos();
  updateCount();
  $("delete").hidden = !entry;
  show("editor");
  refreshContext();
}

function openArchive() {
  $("archive-day").textContent = dateLabel(day);
  $("entries").replaceChildren();
  const months = new Map();
  if (!entries.length) $("entries").append(make("p", "日记簿还没有内容。", "muted"));
  for (const entry of entries) {
    const article = make("article", "", "entry");
    const month = entry.day.slice(0, 7);
    if (!months.has(month)) months.set(month, {month, first: article, count: 0});
    months.get(month).count++;
    const today = entry.day === day;
    const time = make("time", dateLabel(entry.day));
    time.dateTime = entry.day;
    article.append(time, make("p", entry.note, "note"),
      make("p", contextLabel(entry, "未记录地点和天气") + (today ? "" : " · 已锁定"), "metadata"));
    if (entry.count) {
      const details = make("details");
      const images = make("div", "", "photos");
      details.append(make("summary", "查看图片（" + entry.count + "）"), images);
      details.addEventListener("toggle", async () => {
        if (!details.open || images.childElementCount) return;
        try { gallery(images, (await api("entry/" + entry.day)).pictures, false); }
        catch (error) { status(error.message, true); }
      });
      article.append(details);
    }
    if (today && !readonly) {
      const edit = make("button", "编辑今天", "secondary");
      edit.onclick = () => run(openEditor);
      article.append(edit);
    }
    $("entries").append(article);
  }
  renderMonthIndex([...months.values()]);
  show("archive");
  syncMonthWithScroll();
}

function renderMonthIndex(groups) {
  const links = $("month-links");
  monthGroups = links ? groups : [];
  activeMonth = undefined;
  selectedMonthScroll = null;
  if (!links) return;
  links.replaceChildren();
  $("archive-months").hidden = !groups.length;
  for (const group of groups) {
    const [year, month] = group.month.split("-");
    const button = make("button", year + "年" + Number(month) + "月");
    button.type = "button";
    button.append(make("span", group.count + " 篇", "month-count"));
    button.addEventListener("click", () => {
      const offset = compactArchive.matches ? $("archive-months").offsetHeight + 16 : 20;
      const top = group.first.getBoundingClientRect().top + window.scrollY - offset;
      window.scrollTo({top: Math.max(0, top), behavior: "instant"});
      selectedMonthScroll = window.scrollY;
      highlightMonth(group);
    });
    group.button = button;
    links.append(button);
  }
}

function highlightMonth(group) {
  if (!group || activeMonth === group) return;
  activeMonth?.button.removeAttribute("aria-current");
  activeMonth = group;
  group.button.setAttribute("aria-current", "true");
  const links = $("month-links");
  const visible = links.getBoundingClientRect();
  const item = group.button.getBoundingClientRect();
  if (compactArchive.matches) {
    links.scrollLeft += Math.min(0, item.left - visible.left) + Math.max(0, item.right - visible.right);
  } else {
    links.scrollTop += Math.min(0, item.top - visible.top) + Math.max(0, item.bottom - visible.bottom);
  }
}

function syncMonthWithScroll() {
  monthFrame = 0;
  if (screen !== "archive" || !monthGroups.length) return;
  if (selectedMonthScroll !== null && Math.abs(window.scrollY - selectedMonthScroll) < 1) return;
  selectedMonthScroll = null;
  const threshold = compactArchive.matches ? $("archive-months").getBoundingClientRect().bottom + 20 : 36;
  let visible = monthGroups[0];
  for (const group of monthGroups) {
    if (group.first.getBoundingClientRect().top > threshold) break;
    visible = group;
  }
  if (window.scrollY > 0 && window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 2) {
    visible = monthGroups[monthGroups.length - 1];
  }
  highlightMonth(visible);
}

window.addEventListener("scroll", () => {
  if (screen === "archive" && !monthFrame) monthFrame = requestAnimationFrame(syncMonthWithScroll);
}, {passive: true});

async function load(destination) {
  ({today: day, entries, readonly} = await api("entries"));
  if (destination === "archive" || (!destination && !readonly && entries.some(item => item.day === day))) openArchive();
  else await openEditor();
}

function clearPrivateData() {
  day = editingDay = undefined;
  entries = [];
  photos = [];
  savedContext = {};
  contextPromise = null;
  sampledAt = 0;
  readonly = false;
  note.value = "";
  $("photos").replaceChildren();
  $("entries").replaceChildren();
  renderMonthIndex([]);
  $("context").textContent = "";
}

async function run(action) {
  if (busy) return;
  busy = true;
  status();
  const setDisabled = value => {
    document.querySelectorAll("button, #files, #note, #purge-form input").forEach(button => { button.disabled = value; });
  };
  setDisabled(true);
  try { await action(); }
  catch (error) { status(error.message, true); }
  finally { busy = false; setDisabled(false); }
}

function updateCount() {
  $("count").textContent = note.value.length + " / 280";
}
note.addEventListener("input", updateCount);

async function compress(file) {
  if (file.size > 18_000_000) throw new Error("单张原图最多 18 MB。");
  let image;
  try { image = await createImageBitmap(file); }
  catch { throw new Error("无法读取图片，请选择 JPEG、PNG 或 WebP 图片。"); }
  try {
    const scale = Math.min(1, 1400 / Math.max(image.width, image.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(image.width * scale));
    canvas.height = Math.max(1, Math.round(image.height * scale));
    const drawing = canvas.getContext("2d", {alpha: false});
    drawing.fillStyle = "white";
    drawing.fillRect(0, 0, canvas.width, canvas.height);
    drawing.drawImage(image, 0, 0, canvas.width, canvas.height);
    const picture = canvas.toDataURL("image/jpeg", .82);
    if (picture.length > 2_800_024) throw new Error("压缩后的图片仍然太大。");
    return picture;
  } finally { image.close(); }
}

$("files").onchange = event => {
  const files = [...event.target.files];
  event.target.value = "";
  run(async () => {
    if (files.length + photos.length > 3) throw new Error("每篇最多添加 3 张图片。");
    const added = [];
    for (const file of files) added.push(await compress(file));
    photos.push(...added);
    renderPhotos();
  });
};

$("login-form").onsubmit = event => {
  event.preventDefault();
  const credentials = Object.fromEntries(new FormData(event.target));
  run(async () => {
    try { await api("login", credentials); }
    finally { event.target.elements.password.value = ""; }
    await load();
  });
};
$("entry-form").onsubmit = event => {
  event.preventDefault();
  run(async () => {
    const text = note.value.trim();
    if (!text || /[\r\n\u0085\u2028\u2029]/u.test(text)) throw new Error("请只写一行。");
    const located = await (contextPromise && Date.now() - sampledAt < 60000 ? contextPromise : refreshContext());
    const place = located.place || savedContext.place || "";
    const weather = located.weather || savedContext.weather || "";
    try {
      await api("save", {day: editingDay, note: text, pictures: photos, place, weather});
    } catch (error) {
      if (error.status === 403) await load("editor");
      throw error;
    }
    await load("archive");
    status("今天的日记已保存。");
  });
};
$("delete").onclick = () => {
  if (!confirm("确定删除今天的日记和图片？")) return;
  run(async () => {
    try { await api("delete", {day: editingDay}); }
    catch (error) {
      if (error.status === 403) await load("editor");
      throw error;
    }
    await load();
    status("已删除今天的日记。");
  });
};
$("write").onclick = () => run(() => load("editor"));
$("browse").onclick = () => run(() => load("archive"));
$("retired-browse").onclick = () => run(() => load("archive"));
$("purge-form").onsubmit = event => {
  event.preventDefault();
  const form = event.currentTarget;
  const password = form.elements.password.value;
  const confirmed = form.elements.confirm.checked;
  if (!confirmed) return;
  run(async () => {
    try { await api("account/purge", {password, confirm: confirmed}); }
    finally { form.reset(); }
    clearPrivateData();
    show("login");
    status("账号和日记已永久删除。");
  });
};
$("logout").onclick = () => run(async () => {
  await api("logout", {});
  clearPrivateData();
  show("login");
});

load().catch(error => {
  if (screen !== "login") {
    show("login");
    status(error.message, true);
  }
});
