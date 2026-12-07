"use strict";

const examples = [
  ["2026-12-07", "散步回来，煮了一壶桂花乌龙。", "上海 · 多云 · 14 ℃"],
  ["2026-12-04", "落叶把去地铁站的那条路铺成了金色。", "上海 · 晴 · 13 ℃"],
  ["2026-12-01", "给很久没见的朋友打了个电话。", "上海 · 小雨 · 15 ℃"],
  ["2026-11-23", "把晾了一整天的被子收回来，有太阳的味道。", "上海 · 晴 · 18 ℃"],
  ["2026-11-08", "晚饭后绕着湖走了一圈。", "杭州 · 阴 · 16 ℃"],
  ["2026-10-31", "最后一本没读完的书终于翻到了末页。", "上海 · 多云 · 19 ℃"],
  ["2026-10-14", "下班路上闻到了今年第一阵桂花香。", "上海 · 晴 · 22 ℃"],
  ["2026-09-21", "在窗边改稿，听了一下午的雨。", "苏州 · 小雨 · 23 ℃"],
  ["2026-09-03", "买了两颗梨，挑了大的一颗带回家。", "上海 · 多云 · 29 ℃"],
  ["2026-08-18", "傍晚的风终于没有那么热了。", "上海 · 晴 · 30 ℃"],
  ["2026-07-12", "公交车到站前，刚好看到天边一片粉色。", "上海 · 晴 · 31 ℃"],
  ["2026-06-27", "今天的面包第一次烤得像样。", "上海 · 阴 · 25 ℃"],
  ["2026-05-19", "把桌角那盆薄荷挪到了有光的地方。", "上海 · 多云 · 24 ℃"],
  ["2026-04-03", "去巷子尽头的小店吃了一碗馄饨。", "上海 · 小雨 · 14 ℃"],
  ["2026-03-15", "在路边捡到一朵完整的玉兰。", "上海 · 晴 · 17 ℃"],
  ["2026-02-09", "裹着围巾出门，阳光正好照到了人行道上。", "杭州 · 晴 · 9 ℃"],
  ["2026-01-28", "雪停以后，屋檐一直在滴水。", "南京 · 阴 · 3 ℃"],
  ["2025-12-20", "和家人在厨房包了一下午饺子。", "南京 · 晴 · 8 ℃"]
];

const rail = document.getElementById("preview-rail");
const list = document.getElementById("preview-entries");
const bar = document.querySelector(".preview-bar");
const narrow = window.matchMedia("(max-width: 680px)");
const months = [...new Set(examples.map(([date]) => date.slice(0, 7)))];
const entries = [];
let active = 0;
let calendarMonth = months[0];
let style = "track";
let track, dateReadout, monthReadout, calendarSummary;
let frame = 0;
let selectedScroll = null;
let calendarBrowsing = false;

function make(tag, value, className) {
  const node = document.createElement(tag);
  if (value) node.textContent = value;
  if (className) node.className = className;
  return node;
}

function label(date) {
  const [year, month, day] = date.split("-").map(Number);
  return year + "年" + month + "月" + (day ? day + "日" : "");
}

function button(value, action) {
  const node = make("button", value);
  node.type = "button";
  node.addEventListener("click", action);
  return node;
}

for (const [date, note, metadata] of examples) {
  const entry = make("article", "", "entry");
  const time = make("time", label(date));
  time.dateTime = date;
  entry.append(time, make("p", note, "note"), make("p", metadata, "metadata"));
  list.append(entry);
  entries.push(entry);
}

function jump(index) {
  if (index < 0 || index >= entries.length) return;
  const top = entries[index].getBoundingClientRect().top + window.scrollY;
  const extra = rail.getBoundingClientRect().height + bar.offsetHeight + 20;
  const offset = narrow.matches ? extra : bar.offsetHeight + 16;
  window.scrollTo({top: Math.max(0, top - offset), behavior: "instant"});
  selectedScroll = window.scrollY;
  setActive(index);
}

function setCurrent(selectors, value, attribute) {
  for (const node of rail.querySelectorAll(selectors)) {
    const match = node.dataset.month === value || node.dataset.date === value;
    if (match) node.setAttribute("aria-current", attribute);
    else node.removeAttribute("aria-current");
  }
}

function setActive(index) {
  if (index !== active) entries[active].removeAttribute("aria-current");
  active = index;
  const [date] = examples[index];
  const month = date.slice(0, 7);
  entries[index].setAttribute("aria-current", "date");
  if (track) {
    track.value = String(index);
    track.setAttribute("aria-valuetext", label(date));
    dateReadout.textContent = label(date);
    setCurrent("[data-month]", month, "true");
  }
  if (monthReadout) {
    monthReadout.textContent = label(month);
    setCurrent("[data-month]", month, "true");
    const scroll = rail.querySelector(".month-scroll");
    const current = scroll.querySelector('[aria-current="true"]');
    if (current) {
      const bounds = scroll.getBoundingClientRect();
      const item = current.getBoundingClientRect();
      if (narrow.matches) {
        scroll.scrollLeft += Math.min(0, item.left - bounds.left) + Math.max(0, item.right - bounds.right);
      } else {
        scroll.scrollTop += Math.min(0, item.top - bounds.top) + Math.max(0, item.bottom - bounds.bottom);
      }
    }
  }
  if (calendarSummary) {
    calendarSummary.textContent = "月历 · " + label(date);
    if (!calendarBrowsing && calendarMonth !== month) {
      calendarMonth = month;
      renderMonth();
    } else {
      setCurrent("[data-date]", date, "date");
    }
  }
}

function renderTrack() {
  rail.append(make("h2", "日期滑杆", "rail-title"));
  dateReadout = make("p", "", "rail-date");
  const box = make("div", "", "vertical-track");
  track = make("input");
  track.type = "range";
  track.min = "0";
  track.max = String(examples.length - 1);
  track.step = "1";
  track.setAttribute("aria-label", "在日记日期之间滑动");
  track.addEventListener("input", () => jump(Number(track.value)));
  const ticks = make("div", "", "tick-list");
  for (const month of [months[0], months[3], months[6], months[9], months.at(-1)]) {
    const tick = button(label(month), () => jump(examples.findIndex(([date]) => date.startsWith(month))));
    tick.dataset.month = month;
    ticks.append(tick);
  }
  box.append(track, ticks);
  rail.append(dateReadout, box);
}

function renderMonths() {
  rail.append(make("h2", "月份索引", "rail-title"));
  monthReadout = make("p", "", "rail-date");
  const scroll = make("div", "", "month-scroll");
  scroll.tabIndex = 0;
  scroll.setAttribute("aria-label", "滑动查看所有月份");
  for (const month of months) {
    const links = examples.filter(([date]) => date.startsWith(month));
    const node = button(label(month), () => jump(examples.indexOf(links[0])));
    node.dataset.month = month;
    node.append(make("span", links.length + " 篇", "month-count"));
    scroll.append(node);
  }
  rail.append(monthReadout, scroll);
}

function renderMonth() {
  const monthIndex = months.indexOf(calendarMonth);
  const previous = rail.querySelector("#older-month");
  const next = rail.querySelector("#newer-month");
  const title = rail.querySelector("#calendar-month");
  const grid = rail.querySelector(".calendar-grid");
  previous.disabled = monthIndex >= months.length - 1;
  next.disabled = monthIndex === 0;
  title.textContent = label(calendarMonth);
  grid.replaceChildren();
  for (const heading of ["一", "二", "三", "四", "五", "六", "日"]) grid.append(make("span", heading));
  const [year, month] = calendarMonth.split("-").map(Number);
  const padding = (new Date(year, month - 1, 1).getDay() + 6) % 7;
  for (let index = 0; index < padding; index++) grid.append(make("span"));
  const lastDay = new Date(year, month, 0).getDate();
  for (let day = 1; day <= lastDay; day++) {
    const date = calendarMonth + "-" + String(day).padStart(2, "0");
    const index = examples.findIndex(entry => entry[0] === date);
    if (index < 0) {
      const empty = make("span", String(day));
      empty.setAttribute("aria-disabled", "true");
      grid.append(empty);
      continue;
    }
    const node = button(String(day), () => {
      calendarBrowsing = false;
      if (narrow.matches) rail.querySelector("details").open = false;
      jump(index);
    });
    node.dataset.date = date;
    node.setAttribute("aria-label", label(date));
    grid.append(node);
  }
  setCurrent("[data-date]", examples[active][0], "date");
}

function renderCalendar() {
  const details = make("details");
  details.open = !narrow.matches;
  calendarSummary = make("summary");
  const tools = make("div", "", "calendar-tools");
  const older = button("‹", () => {
    calendarBrowsing = true;
    calendarMonth = months[months.indexOf(calendarMonth) + 1];
    renderMonth();
  });
  const newer = button("›", () => {
    calendarBrowsing = true;
    calendarMonth = months[months.indexOf(calendarMonth) - 1];
    renderMonth();
  });
  older.id = "older-month";
  newer.id = "newer-month";
  older.setAttribute("aria-label", "上一个较早的月份");
  newer.setAttribute("aria-label", "下一个较新的月份");
  const title = make("strong");
  title.id = "calendar-month";
  tools.append(older, title, newer);
  details.append(calendarSummary, tools, make("div", "", "calendar-grid"), make("p", "高亮日期有日记。"));
  rail.append(details);
  renderMonth();
}

function selectStyle(nextStyle) {
  style = nextStyle;
  rail.replaceChildren();
  rail.className = "sheet rail " + ({track:"track-card", month:"month-card", calendar:"calendar-card"})[style];
  track = dateReadout = monthReadout = calendarSummary = null;
  calendarBrowsing = false;
  for (const option of document.querySelectorAll("[data-style]")) {
    option.setAttribute("aria-pressed", String(option.dataset.style === style));
  }
  if (style === "track") renderTrack();
  else if (style === "month") renderMonths();
  else {
    calendarMonth = examples[active][0].slice(0, 7);
    renderCalendar();
  }
  setActive(active);
}

function followScroll() {
  frame = 0;
  if (selectedScroll !== null && Math.abs(window.scrollY - selectedScroll) < 1) return;
  selectedScroll = null;
  const headerBottom = bar.getBoundingClientRect().bottom;
  const threshold = (narrow.matches ? Math.max(headerBottom, rail.getBoundingClientRect().bottom) : headerBottom) + 30;
  let index = 0;
  for (const [candidate, entry] of entries.entries()) {
    if (entry.getBoundingClientRect().top > threshold) break;
    index = candidate;
  }
  if (index !== active) setActive(index);
}

for (const option of document.querySelectorAll("[data-style]")) {
  option.addEventListener("click", () => {
    if (option.dataset.style === style) return;
    const selected = active;
    selectStyle(option.dataset.style);
    if (window.scrollY > 0 || selected > 0) jump(selected);
  });
}
window.addEventListener("scroll", () => {
  if (!frame) frame = requestAnimationFrame(followScroll);
}, {passive:true});
if (typeof ResizeObserver === "function") {
  new ResizeObserver(() => {
    document.documentElement.style.setProperty("--bar-size", bar.offsetHeight + "px");
  }).observe(bar);
}
selectStyle(style);
