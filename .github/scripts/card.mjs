#!/usr/bin/env node
/**
 * kasho-terminal · card.mjs
 *
 * 生成 kasho.fun 的终端版首页：纯 ASCII 框线、严格等宽、零依赖。
 * 只使用 Node 内置能力（fetch / fs / Intl），CI 用 Node 20，本地用 Node 24 都能跑。
 *
 * 用法见 docs/plan.md §10。
 */

import { readFile, writeFile, copyFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));

// ---------------------------------------------------------------------------
// 配置
// ---------------------------------------------------------------------------

const DEFAULT_WIDTH = 76;
/** --out 时默认生成的几版（plan §4.4）。card.txt 是 76 的副本。 */
const DEFAULT_WIDTHS = [60, 76, 100];
const PAD_SIDE = 2; // 文字区左右各留 2 空格呼吸

const CITY = { name: "清远", lat: 23.68, lon: 113.06 };
const TZ = "Asia/Shanghai";

const FEED_URL = "https://kasho.fun/feed.json";
const SENTENCES_URL = "https://kasho.fun/sentences.json";
const WEATHER_URL = "https://api.open-meteo.com/v1/forecast";

const SITE = {
  // 标题分隔用 ASCII 的 -，不用 "·"：间隔号是 Ambiguous 宽度，有的终端渲染 1 列有的 2 列，
  // 一旦猜错整行就歪。卡片的骨架只用确定的字符，"内容"里的中文标点才允许有歧义。
  title: "K A S H O  -  kasho.fun",
  subtitle: "桦凇的小站",
  github: "github.com/Ha2eS1onn",
  email: "kash0v0@163.com",
};

/**
 * 头像：从 `blog/public/avatar.jpg` 那张手绘猫脸线稿转出来的。
 * 转法（一次性，产物硬编码在这里，运行时零依赖）：裁掉白边 → 按块取最暗像素下采样
 * （白底细线稿如果按平均缩放，线条会被抹成白色）→ 每 2 行像素压成 1 行字符。
 * 改它的话：必须 12 列宽、6 行高，且只能用 ASCII，否则框会歪。
 */
const AVATAR = [
  "    @    @    ",
  "    @    @    ",
  "    @    @    ",
  "~~~        ~~~",
  "    000000    ",
  "     ----     ",
];
const AVATAR_W = 14;
const AVATAR_GAP = 2;
// 窄于这个宽度就不放头像了，文字都挤不下
const AVATAR_MIN_TEXT = AVATAR_W + AVATAR_GAP + 39;

/**
 * 天气图标，13 列 × 5 行，右对齐放在天气区右侧。
 * 形状抄自 wttr.in 背后那个 wego 项目（frontends/ascii-art-table.go）的图标集，
 * 只把它的 Unicode 字符换成 ASCII：‒ → -、`᾿ → `-'、ʻ ‚ → '、• → o、⚡ → !。
 * 换字符是因为 Unicode 那批是 Ambiguous 宽度，猜错就会把框撑歪。
 */
const ICON_W = 13;
const ICON_GAP = 1;
const ICONS = {
  clear: [
    "    \\ . /    ",
    "   - .-. -   ",
    "  - (   ) -  ",
    "   . `-' .   ",
    "    / ' \\    ",
  ],
  partlyCloudy: [
    "   \\__/      ",
    " __/  .-.    ",
    "   \\_(   ).  ",
    "   /(___(__) ",
    "             ",
  ],
  cloudy: [
    "             ",
    "     .--.    ",
    "  .-(    ).  ",
    " (___.__)__) ",
    "             ",
  ],
  fog: [
    "             ",
    " _ - _ - _ - ",
    "  _ - _ - _  ",
    " _ - _ - _ - ",
    "             ",
  ],
  lightRain: [
    "     .-.     ",
    "    (   ).   ",
    "   (___(__)  ",
    "    ' ' ' '  ",
    "   ' ' ' '   ",
  ],
  heavyRain: [
    "     .-.     ",
    "    (   ).   ",
    "   (___(__)  ",
    "  '''''''    ",
    "  '''''''    ",
  ],
  snow: [
    "     .-.     ",
    "    (   ).   ",
    "   (___(__)  ",
    "    *  *  *  ",
    "   *  *  *   ",
  ],
  thunder: [
    "     .-.     ",
    "    (   ).   ",
    "   (___(__)  ",
    "  ' ' ! ' '  ",
    "  ' ' ! ' '  ",
  ],
};

/** WMO 天气代码 → 图标。认不出来的就不画。 */
export function iconFor(code) {
  if (code === 0 || code === 1) return ICONS.clear;
  if (code === 2) return ICONS.partlyCloudy;
  if (code === 3) return ICONS.cloudy;
  if (code === 45 || code === 48) return ICONS.fog;
  if (code === 51 || code === 53 || code === 55 || code === 56 || code === 57) return ICONS.lightRain;
  if (code === 61 || code === 63 || code === 80 || code === 81) return ICONS.lightRain;
  if (code === 65 || code === 66 || code === 67 || code === 82) return ICONS.heavyRain;
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) return ICONS.snow;
  if (code >= 95 && code <= 99) return ICONS.thunder;
  return null;
}

// ---------------------------------------------------------------------------
// 显示宽度：East Asian Width 的够用子集
//
// 终端里的"一列"不等于"一个字符"：中文占 2 列，组合符占 0 列。
// 框线对齐全靠这个函数，所以它是本项目第一号约束（见 plan §5.1）。
// ---------------------------------------------------------------------------

/** East Asian Wide / Fullwidth：确定占 2 列。 */
const WIDE = [
  [0x1100, 0x115f], // 谚文字母
  [0x2e80, 0x303e], // CJK 部首、符号
  [0x3041, 0x33ff], // 假名、CJK 兼容
  [0x3400, 0x4dbf], // CJK 扩展 A
  [0x4e00, 0x9fff], // CJK 基本区
  [0xa000, 0xa4cf], // 彝文
  [0xa960, 0xa97f], // 谚文字母扩展
  [0xac00, 0xd7a3], // 谚文音节
  [0xf900, 0xfaff], // CJK 兼容表意
  [0xfe10, 0xfe19], // 竖排标点
  [0xfe30, 0xfe6f], // CJK 兼容形式
  [0xff00, 0xff60], // 全角 ASCII
  [0xffe0, 0xffe6], // 全角符号
  [0x1f300, 0x1f64f], // 表情、符号
  [0x1f680, 0x1f6ff], // 交通符号
  [0x1f900, 0x1f9ff], // 补充符号
  [0x20000, 0x2fffd], // CJK 扩展 B+
  [0x30000, 0x3fffd], // CJK 扩展 G+
];

/**
 * East Asian Ambiguous 里、在中文环境按 2 列显示的那批。
 * 中文排版里 — “ ” … · 这类都占满一个汉字位，按 1 列算会破框。
 * 这一组是经验值，self-test 会把用到它们的行列出来，方便肉眼验收。
 */
const AMBIGUOUS_WIDE = [
  [0x00b7, 0x00b7], // · 间隔号
  [0x2010, 0x2016], // ‐ ‑ ‒ – — 破折号
  [0x2018, 0x2019], // ‘ ’
  [0x201c, 0x201d], // “ ”
  [0x2020, 0x2022], // † ‡ •
  [0x2024, 0x2027], // ․ ‥ … ‧
  [0x2030, 0x2030], // ‰
  [0x203b, 0x203b], // ※
  [0x2190, 0x2199], // 箭头
  [0x25a0, 0x25ff], // 几何图形
];

/** 零宽：组合符、连接符、变体选择符。 */
const ZERO = [
  [0x0000, 0x001f], // 控制字符
  [0x007f, 0x009f],
  [0x0300, 0x036f], // 组合用附加符号
  [0x1ab0, 0x1aff],
  [0x200b, 0x200f], // 零宽空格、方向控制
  [0x20d0, 0x20ff],
  [0xfe00, 0xfe0f], // 变体选择符
  [0xfeff, 0xfeff],
];

function inRanges(cp, ranges) {
  // 表都很短（最多二十来项），线性扫足够快，也免得再维护"必须有序"这种隐形约定
  for (const [a, b] of ranges) {
    if (cp >= a && cp <= b) return true;
  }
  return false;
}

/** 单个码点占几列。 */
export function charWidth(cp) {
  if (inRanges(cp, ZERO)) return 0;
  if (inRanges(cp, WIDE)) return 2;
  if (inRanges(cp, AMBIGUOUS_WIDE)) return 2;
  return 1;
}

/** 字符串在终端里占几列。 */
export function displayWidth(str) {
  let w = 0;
  for (const ch of str) w += charWidth(ch.codePointAt(0));
  return w;
}

/** 按显示宽度补空格到指定列数。 */
export function padEndDisplay(str, width) {
  const gap = width - displayWidth(str);
  return gap > 0 ? str + " ".repeat(gap) : str;
}

/** 按显示宽度左补空格。 */
export function padStartDisplay(str, width) {
  const gap = width - displayWidth(str);
  return gap > 0 ? " ".repeat(gap) + str : str;
}

/**
 * 按显示宽度截断，绝不切断代理对。
 * 尾巴用 ASCII 的 ".." 而不是 "…"：省略号是 Ambiguous 宽度，不同终端可能是 1 或 2 列，
 * 而截断后的宽度必须可预测，这里不给终端留发挥空间。
 */
export function truncateDisplay(str, width, tail = "..") {
  if (displayWidth(str) <= width) return str;
  const tailWidth = displayWidth(tail);
  const budget = width - tailWidth;
  let out = "";
  let used = 0;
  for (const ch of str) {
    const w = charWidth(ch.codePointAt(0));
    if (used + w > budget) break;
    out += ch;
    used += w;
  }
  return out + tail;
}

/** 找出字符串里被判为 Ambiguous 双宽的字符，供自测提示。 */
export function ambiguousChars(str) {
  const found = new Set();
  for (const ch of str) {
    const cp = ch.codePointAt(0);
    if (inRanges(cp, AMBIGUOUS_WIDE)) found.add(ch);
  }
  return [...found];
}

// ---------------------------------------------------------------------------
// 取数：本地 fixture 或网络，都支持
// ---------------------------------------------------------------------------

async function readJSON(source, { retries = 2, timeout = 15000 } = {}) {
  const isURL = /^https?:\/\//i.test(source);

  if (!isURL) {
    return JSON.parse(await readFile(source, "utf-8"));
  }

  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const res = await fetch(source, { signal: AbortSignal.timeout(timeout) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } catch (e) {
      lastErr = e;
      if (attempt < retries) await new Promise((r) => setTimeout(r, 600 * (attempt + 1)));
    }
  }
  throw lastErr;
}

function weatherURL(city = CITY) {
  const params = new URLSearchParams({
    latitude: String(city.lat),
    longitude: String(city.lon),
    current: "temperature_2m,relative_humidity_2m,weather_code,wind_speed_10m,wind_direction_10m",
    daily: "sunrise,sunset",
    timezone: TZ,
    forecast_days: "1",
  });
  return `${WEATHER_URL}?${params}`;
}

// ---------------------------------------------------------------------------
// 数据加工
// ---------------------------------------------------------------------------

/** WMO 天气代码 → 中文。够了，不用全表。 */
const WMO = new Map([
  [0, "晴"],
  [1, "晴间多云"],
  [2, "多云"],
  [3, "阴"],
  [45, "雾"],
  [48, "雾凇"],
  [51, "小毛毛雨"],
  [53, "毛毛雨"],
  [55, "大毛毛雨"],
  [56, "冻毛毛雨"],
  [57, "强冻毛毛雨"],
  [61, "小雨"],
  [63, "中雨"],
  [65, "大雨"],
  [66, "冻雨"],
  [67, "强冻雨"],
  [71, "小雪"],
  [73, "中雪"],
  [75, "大雪"],
  [77, "米雪"],
  [80, "小阵雨"],
  [81, "阵雨"],
  [82, "强阵雨"],
  [85, "小阵雪"],
  [86, "大阵雪"],
  [95, "雷阵雨"],
  [96, "雷阵雨伴冰雹"],
  [99, "强雷暴伴冰雹"],
]);

const WIND_DIRS = ["北", "东北", "东", "东南", "南", "西南", "西", "西北"];

/** 角度 → 八方位。 */
export function windDirection(deg) {
  if (typeof deg !== "number" || Number.isNaN(deg)) return "--";
  const idx = Math.round(((deg % 360) + 360) % 360 / 45) % 8;
  return WIND_DIRS[idx];
}

/** km/h → 蒲福风级 0–12。 */
const BEAUFORT_MAX = [1, 5, 11, 19, 28, 38, 49, 61, 74, 88, 102, 117, Infinity];
export function beaufort(kmh) {
  if (typeof kmh !== "number" || Number.isNaN(kmh)) return "--";
  for (let i = 0; i < BEAUFORT_MAX.length; i++) {
    if (kmh < BEAUFORT_MAX[i]) return i;
  }
  return 12;
}

function hhmm(iso) {
  return typeof iso === "string" && iso.length >= 16 ? iso.slice(11, 16) : "--:--";
}

/** 把 Open-Meteo 的响应压成卡片要的几行。任何缺字段都降级成 "--"。 */
export function summarizeWeather(json) {
  const cur = json?.current;
  if (!cur) return null;
  const daily = json.daily ?? {};
  return {
    code: cur.weather_code,
    temp: Number.isFinite(cur.temperature_2m) ? Math.round(cur.temperature_2m) : null,
    humidity: Number.isFinite(cur.relative_humidity_2m) ? Math.round(cur.relative_humidity_2m) : null,
    desc: WMO.get(cur.weather_code) ?? "--",
    windDir: windDirection(cur.wind_direction_10m),
    windLevel: beaufort(cur.wind_speed_10m),
    sunrise: hhmm(daily.sunrise?.[0]),
    sunset: hhmm(daily.sunset?.[0]),
  };
}

/** 取最新 n 篇文章，按发布时间倒序。 */
export function pickPosts(feed, n = 3) {
  const items = Array.isArray(feed?.items) ? feed.items : [];
  return items
    .map((item) => ({
      title: typeof item.title === "string" ? item.title : "(无标题)",
      date: typeof item.date_published === "string" ? item.date_published : item.date_modified,
      url: item.url,
    }))
    .filter((p) => p.date)
    .sort((a, b) => new Date(b.date) - new Date(a.date))
    .slice(0, n);
}

/** 从句子池里抽一条。传 seed 就固定，方便反复看同一张图。 */
export function pickSentence(sentences, seed = null) {
  const pool = Array.isArray(sentences) ? sentences.filter((s) => s && s.content) : [];
  if (pool.length === 0) return null;
  let idx;
  if (seed === null) {
    idx = Math.floor(Math.random() * pool.length);
  } else {
    // 简易 LCG，够稳定复现
    let state = (seed >>> 0) || 1;
    state = (state * 1664525 + 1013904223) >>> 0;
    idx = state % pool.length;
  }
  return pool[idx];
}

function nowParts(date = new Date()) {
  const fmt = new Intl.DateTimeFormat("en-GB", {
    timeZone: TZ,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    weekday: "short",
  });
  const parts = {};
  for (const p of fmt.formatToParts(date)) {
    if (p.type !== "literal") parts[p.type] = p.value;
  }
  const weekMap = { Mon: "周一", Tue: "周二", Wed: "周三", Thu: "周四", Fri: "周五", Sat: "周六", Sun: "周日" };
  return {
    date: `${parts.year}-${parts.month}-${parts.day}`,
    weekday: weekMap[parts.weekday] ?? "",
    time: `${parts.hour}:${parts.minute}`,
  };
}

function formatDate(iso) {
  // feed 里的 date_published 按 UTC 存，博客页面也照这个显示。
  // 卡片跟博客保持一致——不加 8 小时，否则「秋昏杂兴」这种 21:50Z 的会跳到第二天。
  const d = new Date(iso);
  if (Number.isNaN(+d)) return "---- -- --";
  const fmt = new Intl.DateTimeFormat("en-CA", { timeZone: "UTC", year: "numeric", month: "2-digit", day: "2-digit" });
  return fmt.format(d);
}

// ---------------------------------------------------------------------------
// 渲染
// ---------------------------------------------------------------------------

const sanitize = (s) => String(s).replace(/[\r\n\t]/g, " ");

/**
 * 彩色版的配色。用 24 位真彩色（Windows Terminal、iTerm2、绝大多数 Linux 终端都支持）。
 * 这是「挑染」的意思：框线压暗青，脸和标题亮起来，天气图标暖黄。
 */
const STYLES = {
  border: "38;2;70;105;120",
  title: "1;38;2;110;215;230",
  subtitle: "38;2;145;195;210",
  body: "38;2;215;228;235",
  dim: "38;2;120;150;162",
  quote: "38;2;175;215;228",
  avatar: "38;2;205;238;248",
  icon: "38;2;240;205;110",
  link: "38;2;130;190;210",
};

const ANSI_RE = /\x1b\[[0-9;]*m/g;

/** 去掉 ANSI 转义序列。宽度计算和校验都必须在无色文本上做。 */
export function stripAnsi(s) {
  return String(s).replace(ANSI_RE, "");
}

/**
 * 框的几何：总宽 W，两条竖线占 2 列，内部左右各留 2 列呼吸。
 * 文字区 = W - 2 - 2*2 = W - 6。
 */
function frame(width) {
  if (width < 40) throw new Error(`宽度 ${width} 太小，至少要 40 列`);
  const inner = width - 2;
  const text = width - 2 - PAD_SIDE * 2;
  const border = "+" + "-".repeat(inner) + "+";
  return {
    width,
    inner,
    text,
    border,
    blank: () => "|" + " ".repeat(inner) + "|",
    /** 内容行：左右各 2 列呼吸，内容超出就截断。 */
    row(content) {
      const body = padEndDisplay(truncateDisplay(sanitize(content), text), text);
      return "|" + " ".repeat(PAD_SIDE) + body + " ".repeat(PAD_SIDE) + "|";
    },
  };
}

/**
 * 拼出整张卡片。
 * @returns {string[]} 按行切好的字符串
 */
export function renderCard({ width = DEFAULT_WIDTH, now = new Date(), posts = [], sentence = null, weather = null, cityName = CITY.name, color = false } = {}) {
  const f = frame(width);
  const t = nowParts(now);
  const lines = [];

  const paint = (s, key) => (color && s ? `\x1b[${STYLES[key]}m${s}\x1b[0m` : s);
  const PREFIX = "|" + " ".repeat(PAD_SIDE);
  const SUFFIX = " ".repeat(PAD_SIDE) + "|";
  const framed = (body) => PREFIX + body + SUFFIX;
  /** 整行上色，但左右两条竖线固定用框线色，保证整张卡片上下一致 */
  const tint = (full, key) => (color ? paint(full.slice(0, 3), "border") + paint(full.slice(3, -3), key) + paint(full.slice(-3), "border") : full);
  const put = (key, text) => lines.push(key === "border" ? paint(text, "border") : tint(text, key));
  /** 一行里分几段上色。切点都落在 ASCII 区（头像、图标、日期），按字符切等于按列切 */
  const segmented = (body, segs) => {
    if (!color) return framed(body);
    let out = "";
    let at = 0;
    for (const [len, style] of segs) {
      out += paint(body.slice(at, at + len), style);
      at += len;
    }
    return paint(PREFIX, "border") + out + body.slice(at) + paint(SUFFIX, "border");
  };

  put("border", f.border);

  // 标题
  put("title", f.row(SITE.title));
  put("subtitle", f.row(SITE.subtitle));
  put("border", f.border);

  // 时间与天气：左边头像，中间三行字，右边天气图标。窄宽度逐级退回
  put("border", f.blank());
  const infoRows = [
    `${t.date} ${t.weekday}  ${t.time}`,
    weather
      ? `${cityName}  ${weather.desc}  ${weather.temp}C  湿度 ${weather.humidity}%`
      : `${cityName}  --  --C  湿度 --%`,
    weather
      ? `${weather.windDir}风 ${weather.windLevel} 级    日出 ${weather.sunrise}    日落 ${weather.sunset}`
      : `风 -- 级    日出 --:--    日落 --:--`,
  ];

  const withAvatar = f.text >= AVATAR_MIN_TEXT;
  const icon = weather ? iconFor(weather.code) : null;
  const avatarRoom = withAvatar ? AVATAR_W + AVATAR_GAP : 0;
  // 图标 9 列，左侧还得给最长的天气行留够 39 列，否则挤成一团就干脆不画
  const showIcon = !!icon && f.text - avatarRoom - (ICON_W + ICON_GAP) >= 39;
  const iconRoom = showIcon ? ICON_W + ICON_GAP : 0;
  const textRoom = f.text - iconRoom;
  const rowCount = Math.max(infoRows.length, withAvatar ? AVATAR.length : 0, showIcon ? icon.length : 0);

  for (let i = 0; i < rowCount; i++) {
    const avatarPart = withAvatar && i < AVATAR.length ? padEndDisplay(AVATAR[i], AVATAR_W) + " ".repeat(AVATAR_GAP) : "";
    const head = avatarPart + (infoRows[i] ?? "");
    let line = padEndDisplay(truncateDisplay(head, textRoom), textRoom);
    if (showIcon) line += " ".repeat(ICON_GAP) + padEndDisplay(icon[i] ?? "", ICON_W);
    const segs = [];
    if (withAvatar) segs.push([avatarRoom, "avatar"]);
    segs.push([textRoom - avatarRoom, "body"]);
    if (showIcon) segs.push([iconRoom, "icon"]);
    lines.push(segmented(line, segs));
  }
  put("border", f.blank());
  put("border", f.border);

  // 最新文章
  put("body", f.row("最新文章"));
  put("border", f.blank());
  const DATE_COL = 10;
  const MARK = "  > ";
  const titleRoom = f.text - MARK.length - DATE_COL;
  if (posts.length === 0) {
    put("dim", f.row(MARK + "（暂无文章）"));
  } else {
    for (const p of posts) {
      const title = truncateDisplay(p.title, titleRoom);
      const date = formatDate(p.date);
      const body = MARK + padEndDisplay(title, titleRoom) + date;
      lines.push(segmented(body, [[MARK.length, "dim"], [titleRoom, "body"], [DATE_COL, "dim"]]));
    }
  }
  put("border", f.blank());
  put("border", f.border);

  // 一句话
  if (sentence) {
    const quote = `「${sentence.content}」`;
    put("quote", f.row(truncateDisplay(quote, f.text)));
    // sentences.json 里格式不完全统一：有的 author/from 分开，有的把作者写进 from。
    // 统一成 "—— 作者 《出处》"，缺哪个就省哪个。
    const signParts = [sentence.author, sentence.from].filter(Boolean);
    const sign = signParts.length ? `—— ${signParts.join(" ")}` : "";
    put("dim", f.row(padStartDisplay(truncateDisplay(sign, f.text), f.text)));
  } else {
    put("quote", f.row("「今日无话。」"));
    put("border", f.row(""));
  }
  put("border", f.border);

  // 落款
  put("link", f.row(`${SITE.github}   -   ${SITE.email}`));
  put("border", f.border);

  return lines;
}

/**
 * 按屏幕列数挑一版。只在「自己在终端里跑」时有用：HTTP 请求拿不到客户端宽度（plan §4.4），
 * 但本地进程可以问 `process.stdout.columns`。宽窗口给宽版，放不下就退到窄的。
 */
export function selectWidthForColumns(cols, widths = DEFAULT_WIDTHS) {
  const sorted = [...widths].sort((a, b) => a - b);
  if (!Number.isInteger(cols) || cols < 40) return DEFAULT_WIDTH; // 非 TTY 或管道，回退默认
  const fit = sorted.filter((w) => w <= cols);
  return fit.length > 0 ? fit[fit.length - 1] : sorted[0];
}

// ---------------------------------------------------------------------------
// 自测
// ---------------------------------------------------------------------------

function checkWidthTable() {
  const cases = [
    ["ASCII", "kasho.fun", 9],
    ["CJK", "桦凇的小站", 10],
    ["混合", "RenamePro 秋昏杂兴", 18],
    ["全角标点", "「思考本身」", 12],
    ["破折号", "——", 4],
    ["省略号", "…", 2],
    ["间隔号", "·", 2],
    ["emoji", "🌙", 2],
    ["组合符", "e\u0301", 1],
    ["空串", "", 0],
  ];
  const rows = [];
  let ok = true;
  for (const [name, str, expect] of cases) {
    const got = displayWidth(str);
    const pass = got === expect;
    ok = ok && pass;
    rows.push({ name, str, expect, got, pass });
  }
  return { rows, ok };
}

function selfTest() {
  const out = [];
  const line = (s) => out.push(s);

  line("kasho-terminal · self-test");
  line("=".repeat(60));
  line("");

  line("[1] 显示宽度");
  const wt = checkWidthTable();
  for (const r of wt.rows) {
    line(`  ${r.pass ? "OK  " : "FAIL"} ${r.name.padEnd(6)} ${JSON.stringify(r.str)} -> ${r.got}（期望 ${r.expect}）`);
  }
  line("");

  line("[2] 截断：不切断宽度、保留尾巴");
  const cut = truncateDisplay("桦凇的小站是一个很长的中文标题测试用例", 12);
  line(`  ${JSON.stringify(cut)} -> ${displayWidth(cut)} 列（上限 12）  ${displayWidth(cut) <= 12 ? "OK" : "FAIL"}`);
  const cut2 = truncateDisplay("RenamePro", 20);
  line(`  不截断时原样返回：${JSON.stringify(cut2)}  ${cut2 === "RenamePro" ? "OK" : "FAIL"}`);
  line("");

  line("[3] 各宽度下每行严格等宽");
  const fakeFeed = {
    items: [
      { title: "RenamePro", date_published: "2026-10-01T00:00:00.000Z" },
      { title: "秋昏杂兴", date_published: "2026-09-03T00:00:00.000Z" },
      { title: "语言一二事", date_published: "2026-08-29T00:00:00.000Z" },
      {
        title: "一个特别特别特别特别特别特别长的中文标题用来测试截断逻辑是否真的按显示宽度走",
        date_published: "2026-08-01T00:00:00.000Z",
      },
    ],
  };
  const fakeSentence = { content: "思考本身，即是存在。", author: "桦凇", from: "《观星者之死》" };
  const fakeWeather = {
    code: 2,
    temp: 18,
    humidity: 61,
    desc: "多云转晴",
    windDir: "北",
    windLevel: 2,
    sunrise: "06:52",
    sunset: "17:44",
  };

  let allOk = wt.ok;
  for (const width of [60, 76, 100]) {
    const lines = renderCard({
      width,
      now: new Date("2026-11-28T11:47:00+08:00"),
      posts: pickPosts(fakeFeed, 3),
      sentence: fakeSentence,
      weather: fakeWeather,
    });
    const bad = lines
      .map((l, i) => ({ i, w: displayWidth(l), l }))
      .filter((x) => x.w !== width);
    const amb = lines
      .map((l, i) => ({ i, chars: ambiguousChars(l) }))
      .filter((x) => x.chars.length > 0);
    allOk = allOk && bad.length === 0;
    line(`  宽度 ${String(width).padEnd(3)} ${lines.length} 行  ${bad.length === 0 ? "OK" : "FAIL"}`);
    for (const b of bad) line(`      第 ${b.i + 1} 行宽 ${b.w}：${b.l}`);
    if (amb.length) {
      line(`      含 Ambiguous 字符的行：${amb.map((x) => `${x.i + 1}(${x.chars.join("")})`).join(" ")}`);
    }
  }
  line("");

  line("[4] 天气降级");
  const degraded = renderCard({
    width: 76,
    now: new Date("2026-11-28T11:47:00+08:00"),
    posts: pickPosts(fakeFeed, 3),
    sentence: fakeSentence,
    weather: null,
  });
  const degradedOk = degraded.every((l) => displayWidth(l) === 76);
  line(`  无天气数据仍等宽：${degradedOk ? "OK" : "FAIL"}`);
  allOk = allOk && degradedOk;
  line("");

  line("[5] 按终端列数挑版本");
  const pickCases = [
    [120, 100], [100, 100], [90, 76], [76, 76], [60, 60], [50, 60], [undefined, 76], [30, 76],
  ];
  for (const [cols, expect] of pickCases) {
    const got = selectWidthForColumns(cols);
    const pass = got === expect;
    allOk = allOk && pass;
    line(`  ${pass ? "OK  " : "FAIL"} 终端 ${String(cols).padEnd(9)} -> ${got}（期望 ${expect}）`);
  }
  line("");

  line("[6] 天气图标");
  const iconCases = [
    ["晴", 0], ["晴间多云", 1], ["多云", 2], ["阴", 3], ["雾", 45],
    ["小雨", 61], ["大雨", 65], ["阵雨", 80], ["雪", 73], ["雷", 95],
  ];
  for (const [name, code] of iconCases) {
    const icon = iconFor(code);
    const ok = icon && icon.length === 5 && icon.every((l) => displayWidth(l) === ICON_W);
    allOk = allOk && !!ok;
    line(`  ${ok ? "OK  " : "FAIL"} ${name.padEnd(4)} code=${String(code).padStart(2)} ${ok ? "5 行 × " + ICON_W + " 列" : "宽度不对：" + (icon ? icon.map(displayWidth).join(",") : "null")}`);
  }
  allOk = allOk && iconFor(999) === null;
  line(`  ${iconFor(999) === null ? "OK  " : "FAIL"} 未知代码返回 null（不画图标）`);
  line("");

  line("[7] 彩色版");
  const colorBase = {
    width: 76,
    now: new Date("2026-11-28T11:47:00+08:00"),
    posts: pickPosts(fakeFeed, 3),
    sentence: fakeSentence,
    weather: fakeWeather,
  };
  const colorLines = renderCard({ ...colorBase, color: true });
  const plainLines = renderCard({ ...colorBase, color: false });
  const stripped = colorLines.map(stripAnsi);
  const sameAsPlain = stripped.length === plainLines.length && stripped.every((l, i) => l === plainLines[i]);
  const colorWidthOk = stripped.every((l) => displayWidth(l) === 76);
  const hasEscapes = colorLines.some((l) => l.includes("\x1b["));
  allOk = allOk && sameAsPlain && colorWidthOk && hasEscapes;
  line(`  ${hasEscapes ? "OK  " : "FAIL"} 确实带上了 ANSI 转义序列`);
  line(`  ${sameAsPlain ? "OK  " : "FAIL"} 去掉颜色码后逐行等于无色版`);
  line(`  ${colorWidthOk ? "OK  " : "FAIL"} 去掉颜色码后每行仍是 76 列`);
  line("");

  line("=".repeat(60));
  line(allOk ? "全部通过" : "有失败项");

  return { text: out.join("\n"), ok: allOk };
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

function parseArgs(argv) {
  const opts = {
    width: DEFAULT_WIDTH,
    posts: 3,
    fixture: false,
    selfTest: false,
    out: false,
    outdir: null,
    widths: null,
    auto: false,
    color: null, // null = 自动（TTY 才上色），true / false = 强制
    seed: null,
    city: CITY.name,
    feed: null,
    sentences: null,
    weather: null,
    help: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    switch (a) {
      case "--width":
      case "-w":
        opts.width = Number(argv[++i]);
        break;
      case "--auto":
        opts.auto = true;
        break;
      case "--color":
        opts.color = true;
        break;
      case "--no-color":
        opts.color = false;
        break;
      case "--posts":
        opts.posts = Number(argv[++i]);
        break;
      case "--fixture":
        opts.fixture = true;
        break;
      case "--self-test":
        opts.selfTest = true;
        break;
      case "--out":
        opts.out = true;
        break;
      case "--outdir":
        opts.outdir = argv[++i];
        break;
      case "--widths":
        opts.widths = String(argv[++i] ?? "")
          .split(",")
          .map((s) => Number(s.trim()))
          .filter((n) => Number.isFinite(n));
        break;
      case "--seed":
        opts.seed = Number(argv[++i]);
        break;
      case "--city":
        opts.city = argv[++i];
        break;
      case "--feed":
        opts.feed = argv[++i];
        break;
      case "--sentences":
        opts.sentences = argv[++i];
        break;
      case "--weather":
        opts.weather = argv[++i];
        break;
      case "--help":
      case "-h":
        opts.help = true;
        break;
      default:
        throw new Error(`不认识的参数：${a}（用 --help 看用法）`);
    }
  }

  if (!Number.isInteger(opts.width) || opts.width < 40) {
    throw new Error(`--width 必须是 >= 40 的整数，收到 ${opts.width}`);
  }
  if (!Number.isInteger(opts.posts) || opts.posts < 0) {
    throw new Error(`--posts 必须是非负整数，收到 ${opts.posts}`);
  }
  if (opts.widths !== null) {
    if (opts.widths.length === 0) throw new Error("--widths 至少要给一个宽度，例如 --widths 60,76,100");
    for (const w of opts.widths) {
      if (!Number.isInteger(w) || w < 40) throw new Error(`--widths 里的 ${w} 不合法，必须是 >= 40 的整数`);
    }
  }
  return opts;
}

const HELP = `kasho-terminal · card.mjs

  node card.mjs                 生成卡片（联网取天气）
  node card.mjs --fixture       用 fixtures\\ 里的快照，不打网络
  node card.mjs --width 100     指定总宽（默认 76）
  node card.mjs --auto          按当前终端宽度挑一版（本地终端里跑才有用）
  node card.mjs --posts 5       最新文章条数（默认 3）
  node card.mjs --seed 7        固定一句话抽签结果
  node card.mjs --city 广州     只改显示的城市名
  node card.mjs --out           写入 out\\：card-60 / card-76 / card-100（彩色）+ card.txt + card-plain.txt（无色）
  node card.mjs --out --widths 60,76,100,120   自定义要哪几版
  node card.mjs --out --outdir dist            换输出目录（M3 里写进 dist\\）
  node card.mjs --color         强制上色（默认只有直接输出到终端时上色）
  node card.mjs --no-color      强制无色
  node card.mjs --self-test     宽度与对齐自测（不联网）
  node card.mjs --help          这份说明

  数据源可用 --feed / --sentences / --weather 单独覆盖（本地路径或 URL）。
`;

async function loadAll(opts) {
  const fixtures = path.join(HERE, "fixtures");
  const feedSrc = opts.feed ?? (opts.fixture ? path.join(fixtures, "feed.json") : FEED_URL);
  const sentSrc = opts.sentences ?? (opts.fixture ? path.join(fixtures, "sentences.json") : SENTENCES_URL);
  const weatherSrc = opts.weather ?? (opts.fixture ? path.join(fixtures, "weather.json") : weatherURL());

  const [feed, sentences] = await Promise.all([readJSON(feedSrc), readJSON(sentSrc)]);

  // 天气是唯一允许失败的：拿不到就降级，不让整张卡片崩
  let weatherJson = null;
  try {
    weatherJson = await readJSON(weatherSrc);
  } catch (e) {
    process.stderr.write(`[warn] 天气取不到，降级为 "--"：${e.message}\n`);
  }

  return { feed, sentences, weather: summarizeWeather(weatherJson) };
}

async function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (e) {
    process.stderr.write(`${e.message}\n`);
    process.exit(2);
  }

  if (opts.help) {
    process.stdout.write(HELP);
    return;
  }

  if (opts.selfTest) {
    const { text, ok } = selfTest();
    process.stdout.write(text + "\n");
    process.exit(ok ? 0 : 1);
  }

  // --widths / --outdir 只在配合 --out 时才有意义。少了 --out 就是什么都没写，
  // 这种静默失败在 CI 里最难查，所以直接喊出来。
  if (!opts.out && (opts.widths !== null || opts.outdir !== null)) {
    process.stderr.write("[warn] 指定了 --widths / --outdir 但没有 --out，不会写任何文件\n");
  }

  let data;
  try {
    data = await loadAll(opts);
  } catch (e) {
    process.stderr.write(`[error] 数据源读取失败：${e.message}\n`);
    process.exit(1);
  }

  // 数据只取一次、签只抽一次：stdout 和写进文件的几版必须是同一张卡
  const shared = {
    now: new Date(),
    posts: pickPosts(data.feed, opts.posts),
    sentence: pickSentence(data.sentences, opts.seed),
    weather: data.weather,
    cityName: opts.city,
  };

  const useColor = opts.color ?? Boolean(process.stdout.isTTY);
  const shownWidth = opts.auto ? selectWidthForColumns(process.stdout.columns) : opts.width;
  const lines = renderCard({ width: shownWidth, ...shared, color: useColor });
  process.stdout.write(lines.join("\n") + "\n");

  if (opts.out) {
    const dir = path.resolve(opts.outdir ?? path.join(HERE, "out"));
    await mkdir(dir, { recursive: true });
    const widths = opts.widths ?? DEFAULT_WIDTHS;

    for (const width of widths) {
      // card.txt 是默认入口，走彩色版
      const colored = renderCard({ width, ...shared, color: true }).join("\n") + "\n";
      await writeFile(path.join(dir, `card-${width}.txt`), colored, "utf-8");
      process.stderr.write(`[out] ${path.join(dir, `card-${width}.txt`)}\n`);

      // 无色版单独留一份，给管道、重定向、脚本用
      if (width === DEFAULT_WIDTH) {
        const plain = renderCard({ width, ...shared, color: false }).join("\n") + "\n";
        await writeFile(path.join(dir, "card-plain.txt"), plain, "utf-8");
        process.stderr.write(`[out] ${path.join(dir, "card-plain.txt")}\n`);
      }
    }

    // card.txt 是 76 的副本，供 curl 的默认入口用
    const aliasWidth = widths.includes(DEFAULT_WIDTH) ? DEFAULT_WIDTH : widths[0];
    const aliasDst = path.join(dir, "card.txt");
    await copyFile(path.join(dir, `card-${aliasWidth}.txt`), aliasDst);
    process.stderr.write(`[out] ${aliasDst}（= card-${aliasWidth}.txt）\n`);
  }
}

// 只有被当成脚本直接跑时才执行 CLI；被 import 时只导出纯函数，不产生副作用。
const isEntry = (() => {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return fileURLToPath(import.meta.url) === path.resolve(entry);
  } catch {
    return import.meta.url === pathToFileURL(entry).href;
  }
})();

if (isEntry) {
  main().catch((e) => {
    process.stderr.write(`[error] ${e.stack ?? e.message}\n`);
    process.exit(1);
  });
}
