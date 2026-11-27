/**
 * ============================================================================
 * GURU EMPLOYEE MANAGEMENT — PRODUCTION ADMIN PORTAL (ES6+ Vanilla JS)
 * 100% Live AWS Lambda Integration (ap-south-1) + 12-Hour JWT Session Guard
 * Zero hardcoded/mock data.
 * ============================================================================
 */

const API_ENDPOINTS = {
  LOGIN: "https://ty2zuhytz7rketownqebwa57yu0fnqyl.lambda-url.ap-south-1.on.aws/",
  VALIDATE_TOKEN: "https://xontthu7z6lja5by7czgina6bu0xibwt.lambda-url.ap-south-1.on.aws/",
  LOGOUT: "https://lsgabhfqlrj3kmarnsdz4zipgm0wjghy.lambda-url.ap-south-1.on.aws/",
  ADD_USER: "https://6kkveax2odpycdkcmqbkkgp7ry0pgfuz.lambda-url.ap-south-1.on.aws/",
  GET_USERS: "https://i724ue74bql3r72cz3jssrfuoq0mtzim.lambda-url.ap-south-1.on.aws/",
  UPDATE_USER: "https://d5akyosryeklkelyi3nediut3u0epyel.lambda-url.ap-south-1.on.aws/",
  GET_ATTENDANCE: "https://ggs3lc3djpqlwgh765ezxondne0rurok.lambda-url.ap-south-1.on.aws/",
  UPDATE_ATTENDANCE: "https://dnzjwsxotrv6ld6tbdektorqzu0qltkw.lambda-url.ap-south-1.on.aws/",
  ADD_WORK_ENTRY: "https://cewm4wkuc6g6dsxn4wbmmf4b7i0zsgyn.lambda-url.ap-south-1.on.aws/",
  GET_WORK_ENTRIES: "https://uhu6rgtp7xr5rjxj2o2qnw4vhm0sbknm.lambda-url.ap-south-1.on.aws/",
  UPDATE_WORK_ENTRY: "https://moha2xg6akrlatl746hviz6fde0umkgm.lambda-url.ap-south-1.on.aws/"
};

const STORAGE_KEYS = {
  TOKEN: "guru_admin_token",
  USER: "guru_admin_user",
  THEME: "guru_admin_theme"
};

/**
 * ============================================================================
 * APPLICATION STATE & IN-MEMORY EMPLOYEE NAME LOOKUP MAP
 * ============================================================================
 */
const AppState = {
  activeTab: "dashboard",
  workViewMode: "table", // 'table' | 'grid'

  // Live JWT Session Countdown State
  sessionExpiryEpochMs: null,
  sessionTimerIntervalId: null,

  // Sequence counters to prevent race-condition overwrites on rapid tab/filter clicks
  requestSeq: {
    dashboard: 0,
    work: 0,
    attendance: 0,
    users: 0
  },

  // In-memory Map(String(mobile) -> String(name)) for instant display across tabs
  userDirectoryMap: new Map(),

  // Work Entries Cursor Pagination & Filter State
  work: {
    limit: 20,
    currentToken: null,
    nextToken: null,
    hasMore: false,
    tokenStack: [],
    items: [],
    filters: {
      approval: "",
      workDate: "",
      mobile: ""
    }
  },

  // Attendance Cursor Pagination & Filter State
  attendance: {
    limit: 20,
    currentToken: null,
    nextToken: null,
    hasMore: false,
    tokenStack: [],
    items: [],
    filters: {
      approvalStatus: "",
      attendanceDate: "",
      mobile: ""
    }
  },

  // Users Cursor Pagination & Filter State
  users: {
    limit: 20,
    currentToken: null,
    nextToken: null,
    hasMore: false,
    tokenStack: [],
    items: [],
    filters: {
      department: "",
      isActive: "", // "" | "true" | "false"
      accessType: ""
    }
  },

  // Dashboard cache for quick actions & lightbox inspection
  dashboard: {
    pendingWork: [],
    pendingAttendance: []
  },

  // Lightbox Gallery State
  lightbox: {
    images: [],
    currentIndex: 0,
    caption: "",
    zoomed: false
  }
};

/**
 * ============================================================================
 * CORE HTTP CLIENT FOR LIVE AWS LAMBDA ENDPOINTS
 * ============================================================================
 */
async function callLambdaApi(url, payload = {}, options = { includeAuth: true, silentToast: false }) {
  const token = localStorage.getItem(STORAGE_KEYS.TOKEN);
  const headers = {
    "Content-Type": "application/json"
  };

  if (options.includeAuth && token) {
    headers["Authorization"] = `Bearer ${token}`;
  }

  let response;
  let data = {};

  try {
    response = await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify(payload)
    });
  } catch (networkErr) {
    const msg = networkErr.message || "Network request to AWS Lambda failed.";
    if (!options.silentToast) {
      showToast("Network Error", msg, "error");
    }
    throw new Error(msg);
  }

  try {
    data = await response.json();
  } catch (_) {
    data = {};
  }

  // Handle 401 Unauthorized / Expired Token automatically on protected calls
  if (response.status === 401 && options.includeAuth && url !== API_ENDPOINTS.LOGIN) {
    clearAdminSession();
    showLoginScreen("Your 12-hour session has expired. Please sign in again.");
    throw new Error(data.message || "Session expired.");
  }

  if (!response.ok || data.success === false) {
    const errMsg = data.message || `Request failed with status ${response.status}`;
    if (!options.silentToast) {
      showToast("Operation Failed", errMsg, "error");
    }
    throw new Error(errMsg);
  }

  return data;
}

/**
 * ============================================================================
 * EMPLOYEE NAME LOOKUP MAP HELPERS
 * Displays both Employee Name and Mobile Number: e.g. "Kumar (9876543211)"
 * ============================================================================
 */
function indexUsersIntoLookupMap(usersArray = []) {
  if (!Array.isArray(usersArray)) return;
  usersArray.forEach((u) => {
    if (u && u.mobile !== undefined && u.name) {
      AppState.userDirectoryMap.set(String(u.mobile), String(u.name));
    }
  });
}

function getEmployeeName(mobile) {
  if (mobile === undefined || mobile === null) return "";
  return AppState.userDirectoryMap.get(String(mobile)) || "";
}

function formatEmployeeDisplayText(mobile) {
  const name = getEmployeeName(mobile);
  return name ? `${name} (${mobile})` : String(mobile);
}

function renderEmployeeCellHtml(mobile) {
  const name = getEmployeeName(mobile);
  if (name) {
    return `
      <div class="emp-cell">
        <span class="emp-name">${escapeHtml(name)}</span>
        <span class="emp-mobile">${escapeHtml(mobile)}</span>
      </div>
    `;
  }
  return `
    <div class="emp-cell">
      <span class="emp-name mono">${escapeHtml(mobile)}</span>
    </div>
  `;
}

/**
 * Fetch full users directory into memory Map so all Attendance and Work Entry rows
 * can resolve `Name (mobile)` immediately.
 */
async function syncEmployeeDirectoryMap() {
  try {
    let nextToken = null;
    let pagesFetched = 0;
    let totalUsers = [];

    do {
      const payload = { limit: 100 };
      if (nextToken) payload.nextToken = nextToken;
      const res = await callLambdaApi(API_ENDPOINTS.GET_USERS, payload, {
        includeAuth: true,
        silentToast: true
      });
      const batch = Array.isArray(res.data) ? res.data : [];
      indexUsersIntoLookupMap(batch);
      totalUsers = totalUsers.concat(batch);
      nextToken = res.hasMore && res.nextToken ? res.nextToken : null;
      pagesFetched++;
    } while (nextToken && pagesFetched < 10);

    return totalUsers;
  } catch (err) {
    console.warn("Could not pre-sync employee directory map:", err.message);
    return [];
  }
}

/**
 * Lightweight background refresh for Sidebar navigation badges so counts stay
 * in sync when approving/rejecting items inside tabs or adding users.
 */
async function refreshSidebarBadges() {
  try {
    const [pendingWorkRes, pendingAttRes] = await Promise.allSettled([
      callLambdaApi(API_ENDPOINTS.GET_WORK_ENTRIES, { limit: 50, approval: "pending" }, { includeAuth: true, silentToast: true }),
      callLambdaApi(API_ENDPOINTS.GET_ATTENDANCE, { limit: 50, approvalStatus: "pending" }, { includeAuth: true, silentToast: true })
    ]);

    if (pendingWorkRes.status === "fulfilled" && Array.isArray(pendingWorkRes.value.data)) {
      const count = pendingWorkRes.value.data.length;
      document.getElementById("nav-badge-work").textContent = pendingWorkRes.value.hasMore ? `${count}+` : count;
      document.getElementById("kpi-pending-work").textContent = pendingWorkRes.value.hasMore ? `${count}+` : count;
    }

    if (pendingAttRes.status === "fulfilled" && Array.isArray(pendingAttRes.value.data)) {
      const count = pendingAttRes.value.data.length;
      document.getElementById("nav-badge-attendance").textContent = pendingAttRes.value.hasMore ? `${count}+` : count;
      document.getElementById("kpi-pending-attendance").textContent = pendingAttRes.value.hasMore ? `${count}+` : count;
    }

    if (AppState.userDirectoryMap.size > 0) {
      document.getElementById("nav-badge-users").textContent = AppState.userDirectoryMap.size;
    }
  } catch (_) {
    // Non-blocking background sync
  }
}

/**
 * ============================================================================
 * AUTHENTICATION & 12-HOUR JWT SESSION GUARD
 * ============================================================================
 */
function clearAdminSession() {
  localStorage.removeItem(STORAGE_KEYS.TOKEN);
  localStorage.removeItem(STORAGE_KEYS.USER);

  // Stop live session expiry timer
  if (AppState.sessionTimerIntervalId) {
    clearInterval(AppState.sessionTimerIntervalId);
    AppState.sessionTimerIntervalId = null;
  }
  AppState.sessionExpiryEpochMs = null;

  // Wipe in-memory collections & pagination stacks for security
  AppState.userDirectoryMap.clear();
  AppState.work.items = [];
  AppState.work.currentToken = null;
  AppState.work.nextToken = null;
  AppState.work.hasMore = false;
  AppState.work.tokenStack = [];

  AppState.attendance.items = [];
  AppState.attendance.currentToken = null;
  AppState.attendance.nextToken = null;
  AppState.attendance.hasMore = false;
  AppState.attendance.tokenStack = [];

  AppState.users.items = [];
  AppState.users.currentToken = null;
  AppState.users.nextToken = null;
  AppState.users.hasMore = false;
  AppState.users.tokenStack = [];

  AppState.dashboard.pendingWork = [];
  AppState.dashboard.pendingAttendance = [];
  AppState.lightbox.images = [];

  // Wipe rendered DOM tables & close all modals
  [
    "dash-pending-work-tbody",
    "dash-pending-attendance-tbody",
    "work-entries-tbody",
    "work-grid-container",
    "attendance-tbody",
    "users-tbody"
  ].forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.innerHTML = "";
  });

  document.querySelectorAll(".modal-overlay").forEach((m) => m.classList.add("hidden"));
  document.getElementById("sidebar").classList.remove("mobile-open");
  document.getElementById("sidebar-backdrop").classList.add("hidden");
  syncBodyScrollLock();
}

function showLoginScreen(errorMessage = "") {
  document.getElementById("auth-boot-screen").classList.add("hidden");
  document.getElementById("app-shell").classList.add("hidden");
  document.getElementById("login-screen").classList.remove("hidden");

  const alertBox = document.getElementById("login-error-alert");
  if (errorMessage) {
    alertBox.textContent = errorMessage;
    alertBox.classList.remove("hidden");
  } else {
    alertBox.textContent = "";
    alertBox.classList.add("hidden");
  }
}

function showDashboardShell(user, expiresAt = null, remainingSeconds = null) {
  document.getElementById("auth-boot-screen").classList.add("hidden");
  document.getElementById("login-screen").classList.add("hidden");
  document.getElementById("app-shell").classList.remove("hidden");

  updateTopbarAdminProfile(user);
  startSessionExpiryGuard(expiresAt, remainingSeconds);
}

function updateTopbarAdminProfile(userObj = null) {
  let user = userObj;
  if (!user) {
    try {
      const raw = localStorage.getItem(STORAGE_KEYS.USER);
      if (raw) user = JSON.parse(raw);
    } catch (_) {
      user = null;
    }
  }
  const name = (user && user.name) || "Admin";
  const mobile = (user && user.mobile) || "—";
  const initials = name
    .split(" ")
    .filter(Boolean)
    .map((part) => part[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();

  document.getElementById("admin-avatar").textContent = initials || "AD";
  document.getElementById("admin-name-display").textContent = name;
  document.getElementById("admin-mobile-display").textContent = mobile;
}

/**
 * Starts a live countdown timer for the 12-hour JWT session and auto-logs out
 * if the session expires while the browser tab sits open.
 */
function startSessionExpiryGuard(expiresAt, remainingSeconds) {
  if (AppState.sessionTimerIntervalId) {
    clearInterval(AppState.sessionTimerIntervalId);
    AppState.sessionTimerIntervalId = null;
  }

  let targetEpochMs = null;
  if (typeof remainingSeconds === "number" && remainingSeconds > 0) {
    targetEpochMs = Date.now() + remainingSeconds * 1000;
  } else if (expiresAt) {
    const parsed = new Date(expiresAt).getTime();
    if (!isNaN(parsed)) targetEpochMs = parsed;
  }
  if (!targetEpochMs) {
    // Default 12h fallback
    targetEpochMs = Date.now() + 12 * 3600 * 1000;
  }

  AppState.sessionExpiryEpochMs = targetEpochMs;

  const updateTick = () => {
    const pill = document.getElementById("session-expiry-pill");
    if (!AppState.sessionExpiryEpochMs) return;

    const diffMs = AppState.sessionExpiryEpochMs - Date.now();
    if (diffMs <= 0) {
      clearAdminSession();
      showLoginScreen("Your 12-hour admin session has expired. Please sign in again.");
      showToast("Session Expired", "Please sign in again to continue.", "info");
      return;
    }

    if (pill) {
      const totalSeconds = Math.floor(diffMs / 1000);
      const hrs = Math.floor(totalSeconds / 3600);
      const mins = Math.floor((totalSeconds % 3600) / 60);
      pill.textContent = `JWT: ${hrs}h ${mins}m left`;
    }
  };

  updateTick();
  AppState.sessionTimerIntervalId = setInterval(updateTick, 30000);
}

/**
 * 3.A: On Page Load (VALIDATE_TOKEN)
 */
async function validateSessionOnLoad() {
  const token = localStorage.getItem(STORAGE_KEYS.TOKEN);
  if (!token) {
    showLoginScreen();
    return;
  }

  try {
    const response = await fetch(API_ENDPOINTS.VALIDATE_TOKEN, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token })
    });

    const data = await response.json();

    if (
      response.ok &&
      data &&
      data.valid === true &&
      data.user &&
      data.user.accessType === "admin"
    ) {
      localStorage.setItem(STORAGE_KEYS.USER, JSON.stringify(data.user));
      indexUsersIntoLookupMap([data.user]);
      showDashboardShell(data.user, data.expiresAt, data.remainingSeconds);
      await initializeDashboardData();
    } else {
      clearAdminSession();
      const reason =
        data && data.user && data.user.accessType !== "admin"
          ? "Access denied. Admin privileges required."
          : (data && data.message) || "Session expired or invalid. Please sign in.";
      showLoginScreen(reason);
    }
  } catch (err) {
    clearAdminSession();
    showLoginScreen("Unable to verify session token. Please sign in.");
  }
}

/**
 * 3.B: Admin Login Form Handler (LOGIN)
 */
async function handleAdminLogin(e) {
  e.preventDefault();
  const mobileInput = document.getElementById("login-mobile");
  const passwordInput = document.getElementById("login-password");
  const submitBtn = document.getElementById("login-submit-btn");
  const submitLabel = document.getElementById("login-submit-label");
  const alertBox = document.getElementById("login-error-alert");

  const rawMobile = mobileInput.value.trim();
  const password = String(passwordInput.value);

  if (!/^\d{10,15}$/.test(rawMobile) || !password) {
    alertBox.textContent = "Please enter a valid 10 to 15-digit mobile number and password.";
    alertBox.classList.remove("hidden");
    return;
  }

  const mobile = Number(rawMobile);
  alertBox.classList.add("hidden");
  submitBtn.disabled = true;
  submitLabel.textContent = "Authenticating…";

  try {
    const response = await fetch(API_ENDPOINTS.LOGIN, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mobile, password })
    });

    const data = await response.json();

    if (!response.ok || data.success === false) {
      throw new Error(data.message || "Invalid mobile number or password.");
    }

    const userAccessType = data.accessType || (data.user && data.user.accessType);
    if (userAccessType !== "admin") {
      throw new Error("Access denied. Admin privileges required.");
    }

    if (!data.token) {
      throw new Error("Authentication succeeded but no JWT token was returned.");
    }

    localStorage.setItem(STORAGE_KEYS.TOKEN, data.token);
    localStorage.setItem(STORAGE_KEYS.USER, JSON.stringify(data.user || { mobile, accessType: "admin" }));

    if (data.user) {
      indexUsersIntoLookupMap([data.user]);
    }

    passwordInput.value = "";
    showDashboardShell(data.user, data.expiresAt, null);
    showToast("Admin Login Successful", `Welcome back, ${(data.user && data.user.name) || mobile}!`, "success");

    await initializeDashboardData();
  } catch (err) {
    alertBox.textContent = err.message || "Login failed. Please check your credentials.";
    alertBox.classList.remove("hidden");
    showToast("Authentication Error", err.message || "Login failed", "error");
  } finally {
    submitBtn.disabled = false;
    submitLabel.textContent = "Sign In to Admin Portal";
  }
}

/**
 * 3.C: Admin Logout Handler
 */
async function handleAdminLogout() {
  const token = localStorage.getItem(STORAGE_KEYS.TOKEN);
  clearAdminSession();
  showLoginScreen();
  showToast("Logged Out", "Your admin session has been closed.", "info");

  if (token && API_ENDPOINTS.LOGOUT) {
    try {
      await fetch(API_ENDPOINTS.LOGOUT, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${token}`
        },
        body: JSON.stringify({ token })
      });
    } catch (_) {
      // Non-blocking
    }
  }
}

/**
 * ============================================================================
 * INITIALIZE PORTAL DATA AFTER AUTHENTICATION
 * ============================================================================
 */
async function initializeDashboardData() {
  await loadDashboardOverview();
}

/**
 * ============================================================================
 * UTILITY & SECURITY HELPERS
 * ============================================================================
 */
function escapeHtml(value) {
  if (value === null || value === undefined) return "";
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

/**
 * Prevents javascript: or data: XSS payloads in image/anchor URLs.
 * Only permits valid http: or https: URLs.
 */
function sanitizeHttpUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== "string") return "";
  try {
    const parsed = new URL(rawUrl.trim(), window.location.origin);
    if (parsed.protocol === "https:" || parsed.protocol === "http:") {
      return parsed.href;
    }
  } catch (_) {
    return "";
  }
  return "";
}

/**
 * Validates that lat/long are finite numbers within geographic bounds and not (0,0) or empty strings.
 */
function hasValidGps(lat, lng) {
  if (lat === null || lat === undefined || lng === null || lng === undefined) return false;
  if (String(lat).trim() === "" || String(lng).trim() === "") return false;
  const latNum = Number(lat);
  const lngNum = Number(lng);
  if (!Number.isFinite(latNum) || !Number.isFinite(lngNum)) return false;
  if (latNum === 0 && lngNum === 0) return false;
  return latNum >= -90 && latNum <= 90 && lngNum >= -180 && lngNum <= 180;
}

function shortenId(id = "") {
  const str = String(id);
  if (str.length <= 13) return str;
  return `${str.slice(0, 8)}…${str.slice(-4)}`;
}

function getTodayDateString() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function calculateWorkingHours(checkin, checkout) {
  if (!checkin) return "—";
  if (!checkout) return "Active (Checked In)";
  const start = new Date(String(checkin).replace(" ", "T"));
  const end = new Date(String(checkout).replace(" ", "T"));
  if (isNaN(start.getTime()) || isNaN(end.getTime())) return "—";
  const diffMs = end - start;
  if (diffMs <= 0) return "0h 0m";
  const totalMinutes = Math.floor(diffMs / 60000);
  const hours = Math.floor(totalMinutes / 60);
  const mins = totalMinutes % 60;
  return `${hours}h ${mins}m`;
}

function showToast(title, message, type = "info") {
  const container = document.getElementById("toast-container");
  if (!container) return;
  const toast = document.createElement("div");
  toast.className = `toast ${type}`;
  toast.innerHTML = `
    <div class="toast-content">
      <div class="toast-title">${escapeHtml(title)}</div>
      <div class="toast-msg">${escapeHtml(message)}</div>
    </div>
  `;
  container.appendChild(toast);
  setTimeout(() => {
    toast.style.opacity = "0";
    toast.style.transform = "translateX(20px)";
    toast.style.transition = "all 0.2s ease";
    setTimeout(() => toast.remove(), 220);
  }, 3800);
}

async function copyToClipboard(text, label = "ID") {
  try {
    await navigator.clipboard.writeText(text);
    showToast("Copied to Clipboard", `${label}: ${text}`, "success");
  } catch (_) {
    showToast("Copied", `${label}: ${text}`, "info");
  }
}

function renderSkeletonRows(tbodyId, colCount = 6, rowCount = 5) {
  const tbody = document.getElementById(tbodyId);
  if (!tbody) return;
  let html = "";
  for (let r = 0; r < rowCount; r++) {
    html += "<tr>";
    for (let c = 0; c < colCount; c++) {
      html += `<td><div class="skeleton-line ${c === colCount - 1 ? "pill" : "sm"}"></div></td>`;
    }
    html += "</tr>";
  }
  tbody.innerHTML = html;
}

function renderEmptyStateHtml(title, subtitle) {
  return `
    <div class="empty-state-box">
      <div class="empty-state-icon">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
          <path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"></path>
          <polyline points="3.27 6.96 12 12.01 20.73 6.96"></polyline>
          <line x1="12" y1="22.08" x2="12" y2="12"></line>
        </svg>
      </div>
      <h4>${escapeHtml(title)}</h4>
      <p>${escapeHtml(subtitle)}</p>
    </div>
  `;
}

/**
 * CSV Export hardened against Spreadsheet Formula Injection (=, +, -, @, \t, \r)
 * and prefixed with UTF-8 BOM (\uFEFF) for Excel Unicode compatibility.
 */
function exportToCsv(filename, headers, rows) {
  if (!rows || rows.length === 0) {
    showToast("Export CSV", "No records in current view to export.", "info");
    return;
  }
  const escapeCsvCell = (cell) => {
    if (cell === null || cell === undefined) return '""';
    let str = String(cell);
    // Neutralize formula injection if cell starts with =, +, -, @, tab, or CR
    if (/^[=+\-@\t\r]/.test(str)) {
      str = `'${str}`;
    }
    return `"${str.replace(/"/g, '""')}"`;
  };
  const csvLines = [
    headers.map(escapeCsvCell).join(","),
    ...rows.map((row) => row.map(escapeCsvCell).join(","))
  ];
  const blob = new Blob(["\uFEFF" + csvLines.join("\n")], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `${filename}_${getTodayDateString()}.csv`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
  showToast("CSV Exported", `Downloaded ${rows.length} rows to ${link.download}`, "success");
}

/**
 * ============================================================================
 * PAYLOAD BUILDERS (Strictly omitting empty filter keys per specification)
 * ============================================================================
 */
function buildGetWorkEntriesPayload(state) {
  const payload = {
    limit: Number(state.limit) || 20
  };
  if (state.currentToken) {
    payload.nextToken = state.currentToken;
  }
  if (state.filters.approval && state.filters.approval.trim() !== "") {
    payload.approval = state.filters.approval.trim();
  }
  if (state.filters.workDate && state.filters.workDate.trim() !== "") {
    payload.workDate = state.filters.workDate.trim();
  }
  if (state.filters.mobile && String(state.filters.mobile).trim() !== "") {
    const rawMobile = String(state.filters.mobile).trim();
    if (/^\d+$/.test(rawMobile) && Number.isSafeInteger(Number(rawMobile))) {
      payload.mobile = Number(rawMobile);
    }
  }
  return payload;
}

function buildGetAttendancePayload(state) {
  const payload = {
    limit: Number(state.limit) || 20
  };
  if (state.currentToken) {
    payload.nextToken = state.currentToken;
  }
  if (state.filters.approvalStatus && state.filters.approvalStatus.trim() !== "") {
    payload.approvalStatus = state.filters.approvalStatus.trim();
  }
  if (state.filters.attendanceDate && state.filters.attendanceDate.trim() !== "") {
    payload.attendanceDate = state.filters.attendanceDate.trim();
  }
  if (state.filters.mobile && String(state.filters.mobile).trim() !== "") {
    const rawMobile = String(state.filters.mobile).trim();
    if (/^\d+$/.test(rawMobile) && Number.isSafeInteger(Number(rawMobile))) {
      payload.mobile = Number(rawMobile);
    }
  }
  return payload;
}

function buildGetUsersPayload(state) {
  const payload = {
    limit: Number(state.limit) || 20
  };
  if (state.currentToken) {
    payload.nextToken = state.currentToken;
  }
  if (state.filters.department && state.filters.department.trim() !== "") {
    payload.department = state.filters.department.trim();
  }
  if (state.filters.isActive === "true") {
    payload.isActive = true;
  } else if (state.filters.isActive === "false") {
    payload.isActive = false;
  }
  if (state.filters.accessType && state.filters.accessType.trim() !== "") {
    payload.accessType = state.filters.accessType.trim();
  }
  return payload;
}

/**
 * ============================================================================
 * 1. DASHBOARD OVERVIEW TAB (LIVE DATA WITH RESILIENT Promise.allSettled)
 * ============================================================================
 */
async function loadDashboardOverview() {
  const seq = ++AppState.requestSeq.dashboard;
  renderSkeletonRows("dash-pending-work-tbody", 4, 4);
  renderSkeletonRows("dash-pending-attendance-tbody", 4, 4);

  const todayStr = getTodayDateString();
  document.getElementById("kpi-today-date-label").textContent = `Date: ${todayStr}`;

  const [usersResult, pendingWorkResult, pendingAttResult, todayAttResult] = await Promise.allSettled([
    syncEmployeeDirectoryMap(),
    callLambdaApi(API_ENDPOINTS.GET_WORK_ENTRIES, { limit: 50, approval: "pending" }, { includeAuth: true, silentToast: true }),
    callLambdaApi(API_ENDPOINTS.GET_ATTENDANCE, { limit: 50, approvalStatus: "pending" }, { includeAuth: true, silentToast: true }),
    callLambdaApi(API_ENDPOINTS.GET_ATTENDANCE, { limit: 50, attendanceDate: todayStr }, { includeAuth: true, silentToast: true })
  ]);

  if (seq !== AppState.requestSeq.dashboard) return;

  // 1. Users KPI
  const allUsers = usersResult.status === "fulfilled" ? usersResult.value : [];
  const activeUsersCount = allUsers.filter((u) => Boolean(u.isActive)).length;
  const inactiveUsersCount = allUsers.length - activeUsersCount;
  document.getElementById("kpi-total-users").textContent = allUsers.length;
  document.getElementById("kpi-active-users").textContent = activeUsersCount;
  document.getElementById("kpi-inactive-users").textContent = inactiveUsersCount;
  document.getElementById("nav-badge-users").textContent = allUsers.length;

  // 2. Today's Attendance Check-ins KPI
  if (todayAttResult.status === "fulfilled") {
    const todayAttList = Array.isArray(todayAttResult.value.data) ? todayAttResult.value.data : [];
    document.getElementById("kpi-today-checkins").textContent =
      todayAttResult.value.hasMore ? `${todayAttList.length}+` : todayAttList.length;
  } else {
    document.getElementById("kpi-today-checkins").textContent = "—";
  }

  // 3. Pending Work Entries KPI & Table
  if (pendingWorkResult.status === "fulfilled") {
    const pendingWorkRes = pendingWorkResult.value;
    const pendingWorkList = Array.isArray(pendingWorkRes.data) ? pendingWorkRes.data : [];
    AppState.dashboard.pendingWork = pendingWorkList;
    const workCountLabel = pendingWorkRes.hasMore ? `${pendingWorkList.length}+` : pendingWorkList.length;
    document.getElementById("kpi-pending-work").textContent = workCountLabel;
    document.getElementById("nav-badge-work").textContent = workCountLabel;
    renderDashboardPendingWork(pendingWorkList.slice(0, 5));
  } else {
    document.getElementById("kpi-pending-work").textContent = "—";
    document.getElementById("dash-pending-work-tbody").innerHTML = `
      <tr>
        <td colspan="4" class="empty-state">
          ${renderEmptyStateHtml("Unable to Load Pending Work", pendingWorkResult.reason?.message || "Please try refreshing.")}
        </td>
      </tr>
    `;
  }

  // 4. Pending Attendance KPI & Table
  if (pendingAttResult.status === "fulfilled") {
    const pendingAttRes = pendingAttResult.value;
    const pendingAttList = Array.isArray(pendingAttRes.data) ? pendingAttRes.data : [];
    AppState.dashboard.pendingAttendance = pendingAttList;
    const attCountLabel = pendingAttRes.hasMore ? `${pendingAttList.length}+` : pendingAttList.length;
    document.getElementById("kpi-pending-attendance").textContent = attCountLabel;
    document.getElementById("nav-badge-attendance").textContent = attCountLabel;
    renderDashboardPendingAttendance(pendingAttList.slice(0, 5));
  } else {
    document.getElementById("kpi-pending-attendance").textContent = "—";
    document.getElementById("dash-pending-attendance-tbody").innerHTML = `
      <tr>
        <td colspan="4" class="empty-state">
          ${renderEmptyStateHtml("Unable to Load Pending Attendance", pendingAttResult.reason?.message || "Please try refreshing.")}
        </td>
      </tr>
    `;
  }
}

function renderDashboardPendingWork(items) {
  const tbody = document.getElementById("dash-pending-work-tbody");
  if (!items.length) {
    tbody.innerHTML = `
      <tr>
        <td colspan="4" class="empty-state">
          ${renderEmptyStateHtml("No Pending Work Entries", "All submitted field work entries have been reviewed.")}
        </td>
      </tr>
    `;
    return;
  }

  tbody.innerHTML = items
    .map((item) => {
      const photos = (Array.isArray(item.images) ? item.images : [])
        .map(sanitizeHttpUrl)
        .filter(Boolean);
      const validCoords = hasValidGps(item.lat, item.long);
      const mapUrl = validCoords
        ? `https://www.google.com/maps?q=${encodeURIComponent(Number(item.lat))},${encodeURIComponent(Number(item.long))}`
        : null;

      return `
        <tr data-row-work-id="${escapeHtml(item.workId)}">
          <td>
            ${renderEmployeeCellHtml(item.mobile)}
            <div style="font-size:11px;color:var(--text-muted);margin-top:2px;">${escapeHtml(item.workDate || "")}</div>
          </td>
          <td>
            <div style="max-width:250px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;" title="${escapeHtml(item.description)}">
              ${escapeHtml(item.description || "—")}
            </div>
            ${
              mapUrl
                ? `<a href="${mapUrl}" target="_blank" rel="noopener noreferrer" class="gps-link" style="margin-top:4px;">
                     📍 ${Number(item.lat).toFixed(4)}, ${Number(item.long).toFixed(4)}
                   </a>`
                : ""
            }
          </td>
          <td>
            ${
              photos.length > 0
                ? `<button type="button" class="thumb-badge-btn" data-lightbox-workid="${escapeHtml(item.workId)}">
                     <div class="thumb-stack">
                       ${photos
                         .slice(0, 2)
                         .map((src) => `<img src="${escapeHtml(src)}" alt="Site photo" loading="lazy" />`)
                         .join("")}
                     </div>
                     <span>${photos.length}</span>
                   </button>`
                : `<span style="color:var(--text-muted);font-size:12px;">0</span>`
            }
          </td>
          <td class="text-right">
            <div class="action-btn-group">
              <button type="button" class="btn btn-approve btn-xs" data-quick-work-id="${escapeHtml(item.workId)}" data-quick-work-status="approved">Approve</button>
              <button type="button" class="btn btn-reject btn-xs" data-quick-work-id="${escapeHtml(item.workId)}" data-quick-work-status="rejected">Reject</button>
            </div>
          </td>
        </tr>
      `;
    })
    .join("");
}

function renderDashboardPendingAttendance(items) {
  const tbody = document.getElementById("dash-pending-attendance-tbody");
  if (!items.length) {
    tbody.innerHTML = `
      <tr>
        <td colspan="4" class="empty-state">
          ${renderEmptyStateHtml("No Pending Attendance", "All attendance check-in/out logs are up to date.")}
        </td>
      </tr>
    `;
    return;
  }

  tbody.innerHTML = items
    .map((item) => {
      const duration = calculateWorkingHours(item.checkin, item.checkout);
      const checkinTime = item.checkin ? String(item.checkin).split(" ")[1] || item.checkin : "—";
      const checkoutTime = item.checkout ? String(item.checkout).split(" ")[1] || item.checkout : "Active";

      return `
        <tr data-row-att-id="${escapeHtml(item.id)}">
          <td>
            ${renderEmployeeCellHtml(item.mobile)}
            <div style="font-size:11px;color:var(--text-muted);margin-top:2px;">${escapeHtml(item.attendanceDate || "")}</div>
          </td>
          <td>
            <div class="mono" style="font-size:12px;">In: ${escapeHtml(checkinTime)}</div>
            <div class="mono" style="font-size:12px;color:var(--text-secondary);">Out: ${escapeHtml(checkoutTime)}</div>
          </td>
          <td>
            <span class="mono" style="font-weight:600;font-size:12px;">${escapeHtml(duration)}</span>
          </td>
          <td class="text-right">
            <div class="action-btn-group">
              <button type="button" class="btn btn-approve btn-xs" data-quick-att-id="${escapeHtml(item.id)}" data-quick-att-status="approved">Approve</button>
              <button type="button" class="btn btn-reject btn-xs" data-quick-att-id="${escapeHtml(item.id)}" data-quick-att-status="rejected">Reject</button>
            </div>
          </td>
        </tr>
      `;
    })
    .join("");
}

/**
 * ============================================================================
 * 2. WORK ENTRIES MANAGEMENT TAB (LIVE DATA)
 * ============================================================================
 */
async function loadWorkEntries() {
  const seq = ++AppState.requestSeq.work;
  renderSkeletonRows("work-entries-tbody", 8, 5);
  try {
    if (AppState.userDirectoryMap.size === 0) {
      await syncEmployeeDirectoryMap();
    }

    const payload = buildGetWorkEntriesPayload(AppState.work);
    const res = await callLambdaApi(API_ENDPOINTS.GET_WORK_ENTRIES, payload);

    if (seq !== AppState.requestSeq.work) return;

    AppState.work.items = Array.isArray(res.data) ? res.data : [];
    AppState.work.nextToken = res.nextToken || null;
    AppState.work.hasMore = Boolean(res.hasMore);

    renderWorkEntriesView();
    updateWorkPaginationControls();
  } catch (err) {
    if (seq !== AppState.requestSeq.work) return;
    document.getElementById("work-entries-tbody").innerHTML = `
      <tr>
        <td colspan="8" class="empty-state">
          ${renderEmptyStateHtml("Unable to Load Work Entries", err.message || "Check connection and retry.")}
        </td>
      </tr>
    `;
  }
}

function renderWorkEntriesView() {
  const items = AppState.work.items;
  const tbody = document.getElementById("work-entries-tbody");
  const gridContainer = document.getElementById("work-grid-container");

  if (!items.length) {
    tbody.innerHTML = `
      <tr>
        <td colspan="8" class="empty-state">
          ${renderEmptyStateHtml("No Work Entries Found", "No work entries matched the active filters.")}
        </td>
      </tr>
    `;
    gridContainer.innerHTML = `
      <div class="panel-card glass-panel empty-state" style="grid-column: 1 / -1;">
        ${renderEmptyStateHtml("No Work Entries Found", "Try clearing or changing your approval, date, or mobile filters.")}
      </div>
    `;
    return;
  }

  // Render Table View
  tbody.innerHTML = items
    .map((item) => {
      const photos = (Array.isArray(item.images) ? item.images : [])
        .map(sanitizeHttpUrl)
        .filter(Boolean);
      const validCoords = hasValidGps(item.lat, item.long);
      const mapUrl = validCoords
        ? `https://www.google.com/maps?q=${encodeURIComponent(Number(item.lat))},${encodeURIComponent(Number(item.long))}`
        : null;
      const statusClass = String(item.approval || "pending").toLowerCase();

      return `
        <tr data-row-work-id="${escapeHtml(item.workId)}">
          <td>
            <div class="id-copy-wrap" title="${escapeHtml(item.workId)}">
              <span>${escapeHtml(shortenId(item.workId))}</span>
              <button type="button" class="copy-id-btn" data-copy-text="${escapeHtml(item.workId)}" data-copy-label="Work ID" title="Copy full workId">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" class="icon-xs">
                  <rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect>
                  <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path>
                </svg>
              </button>
            </div>
          </td>
          <td>${renderEmployeeCellHtml(item.mobile)}</td>
          <td>
            <div style="font-weight:600;">${escapeHtml(item.workDate || "—")}</div>
            <div class="mono" style="font-size:11.5px;color:var(--text-muted);">${escapeHtml(item.createdAt || "—")}</div>
          </td>
          <td style="max-width:320px;">
            <div class="work-desc-cell" style="line-height:1.45;">${escapeHtml(item.description || "—")}</div>
          </td>
          <td>
            ${
              mapUrl
                ? `<a href="${mapUrl}" target="_blank" rel="noopener noreferrer" class="gps-link">
                     <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" class="icon-xs">
                       <path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"></path>
                       <circle cx="12" cy="10" r="3"></circle>
                     </svg>
                     <span>${Number(item.lat).toFixed(4)}, ${Number(item.long).toFixed(4)}</span>
                   </a>`
                : `<span style="color:var(--text-muted);font-size:12px;">No GPS</span>`
            }
          </td>
          <td>
            ${
              photos.length > 0
                ? `<button type="button" class="thumb-badge-btn" data-lightbox-workid="${escapeHtml(item.workId)}">
                     <div class="thumb-stack">
                       ${photos
                         .slice(0, 3)
                         .map((src) => `<img src="${escapeHtml(src)}" alt="Work thumbnail" loading="lazy" />`)
                         .join("")}
                     </div>
                     <span>${photos.length} Photo${photos.length > 1 ? "s" : ""}</span>
                   </button>`
                : `<span style="color:var(--text-muted);font-size:12px;">0 Photos</span>`
            }
          </td>
          <td>
            <span class="status-pill ${escapeHtml(statusClass)}" data-status-badge-work="${escapeHtml(item.workId)}">${escapeHtml(item.approval)}</span>
          </td>
          <td class="text-right">
            <div class="action-btn-group">
              <button type="button" class="btn btn-approve btn-xs" data-quick-work-id="${escapeHtml(item.workId)}" data-quick-work-status="approved" ${item.approval === "approved" ? "disabled" : ""}>Approve</button>
              <button type="button" class="btn btn-reject btn-xs" data-quick-work-id="${escapeHtml(item.workId)}" data-quick-work-status="rejected" ${item.approval === "rejected" ? "disabled" : ""}>Reject</button>
              <button type="button" class="btn btn-outline btn-xs" data-edit-work-id="${escapeHtml(item.workId)}">Edit</button>
            </div>
          </td>
        </tr>
      `;
    })
    .join("");

  // Render Card Grid View
  gridContainer.innerHTML = items
    .map((item) => {
      const photos = (Array.isArray(item.images) ? item.images : [])
        .map(sanitizeHttpUrl)
        .filter(Boolean);
      const validCoords = hasValidGps(item.lat, item.long);
      const mapUrl = validCoords
        ? `https://www.google.com/maps?q=${encodeURIComponent(Number(item.lat))},${encodeURIComponent(Number(item.long))}`
        : null;
      const statusClass = String(item.approval || "pending").toLowerCase();

      return `
        <div class="work-grid-card glass-panel" data-row-work-id="${escapeHtml(item.workId)}">
          <div class="work-card-header">
            <div class="id-copy-wrap" title="${escapeHtml(item.workId)}">
              <span>${escapeHtml(shortenId(item.workId))}</span>
              <button type="button" class="copy-id-btn" data-copy-text="${escapeHtml(item.workId)}" data-copy-label="Work ID">📋</button>
            </div>
            <span class="status-pill ${escapeHtml(statusClass)}" data-status-badge-work="${escapeHtml(item.workId)}">${escapeHtml(item.approval)}</span>
          </div>

          <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:10px;">
            ${renderEmployeeCellHtml(item.mobile)}
            <span style="font-size:12px;color:var(--text-secondary);">📅 ${escapeHtml(item.workDate || "—")}</span>
          </div>

          <p class="work-card-desc">${escapeHtml(item.description || "—")}</p>

          ${
            photos.length > 0
              ? `<div class="work-card-gallery">
                   ${photos
                     .map(
                       (src, idx) =>
                         `<img src="${escapeHtml(src)}" alt="Work photo ${idx + 1}" loading="lazy" data-lightbox-workid="${escapeHtml(item.workId)}" data-lightbox-idx="${idx}" />`
                     )
                     .join("")}
                 </div>`
              : ""
          }

          <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:6px;">
            ${
              mapUrl
                ? `<a href="${mapUrl}" target="_blank" rel="noopener noreferrer" class="gps-link">
                     📍 ${Number(item.lat).toFixed(4)}, ${Number(item.long).toFixed(4)}
                   </a>`
                : `<span style="color:var(--text-muted);font-size:12px;">No GPS</span>`
            }
            <span class="mono" style="font-size:11px;color:var(--text-muted);">${escapeHtml(item.createdAt || "")}</span>
          </div>

          <div class="work-card-footer">
            <button type="button" class="btn btn-outline btn-xs" data-edit-work-id="${escapeHtml(item.workId)}">Edit Entry</button>
            <div class="action-btn-group">
              <button type="button" class="btn btn-approve btn-xs" data-quick-work-id="${escapeHtml(item.workId)}" data-quick-work-status="approved" ${item.approval === "approved" ? "disabled" : ""}>Approve</button>
              <button type="button" class="btn btn-reject btn-xs" data-quick-work-id="${escapeHtml(item.workId)}" data-quick-work-status="rejected" ${item.approval === "rejected" ? "disabled" : ""}>Reject</button>
            </div>
          </div>
        </div>
      `;
    })
    .join("");
}

function updateWorkPaginationControls() {
  const pageNum = AppState.work.tokenStack.length + 1;
  document.getElementById("work-count-label").textContent = AppState.work.items.length;
  document.getElementById("work-page-num").textContent = pageNum;
  document.getElementById("work-prev-btn").disabled = AppState.work.tokenStack.length === 0;
  document.getElementById("work-next-btn").disabled = !AppState.work.hasMore || !AppState.work.nextToken;
}

function findWorkEntryById(workId) {
  return (
    AppState.work.items.find((w) => w.workId === workId) ||
    AppState.dashboard.pendingWork.find((w) => w.workId === workId) ||
    null
  );
}

/**
 * Instant Optimistic UI + Live Lambda Call for Work Entry Approval
 */
async function handleQuickWorkApproval(workId, approvalStatus, triggerBtn) {
  const existing = findWorkEntryById(workId);
  const payload = {
    workId,
    approval: approvalStatus
  };
  if (existing && existing.description !== undefined) {
    payload.description = existing.description;
  }

  const rowContainer = triggerBtn ? triggerBtn.closest("[data-row-work-id]") : null;
  const rowButtons = rowContainer ? rowContainer.querySelectorAll("button[data-quick-work-id]") : [];
  rowButtons.forEach((b) => (b.disabled = true));

  try {
    const res = await callLambdaApi(API_ENDPOINTS.UPDATE_WORK_ENTRY, payload);

    if (existing) {
      existing.approval = approvalStatus;
    }

    document.querySelectorAll(`[data-status-badge-work="${CSS.escape(workId)}"]`).forEach((badge) => {
      badge.className = `status-pill ${approvalStatus}`;
      badge.textContent = approvalStatus;
    });

    showToast(
      "Work Entry Updated",
      res.message || `Work entry ${shortenId(workId)} marked as ${approvalStatus}.`,
      "success"
    );

    if (AppState.activeTab === "dashboard") {
      await loadDashboardOverview();
    } else {
      await Promise.all([loadWorkEntries(), refreshSidebarBadges()]);
    }
  } catch (err) {
    rowButtons.forEach((b) => (b.disabled = false));
  }
}

function openEditWorkModal(workId) {
  const item = findWorkEntryById(workId);
  if (!item) return;

  document.getElementById("edit-work-id").value = item.workId;
  document.getElementById("edit-work-employee").value = formatEmployeeDisplayText(item.mobile);
  document.getElementById("edit-work-approval").value = item.approval || "pending";
  document.getElementById("edit-work-description").value = item.description || "";

  openModal("edit-work-modal");
}

/**
 * ============================================================================
 * 3. ATTENDANCE APPROVALS TAB (LIVE DATA)
 * ============================================================================
 */
async function loadAttendance() {
  const seq = ++AppState.requestSeq.attendance;
  renderSkeletonRows("attendance-tbody", 8, 5);
  try {
    if (AppState.userDirectoryMap.size === 0) {
      await syncEmployeeDirectoryMap();
    }

    const payload = buildGetAttendancePayload(AppState.attendance);
    const res = await callLambdaApi(API_ENDPOINTS.GET_ATTENDANCE, payload);

    if (seq !== AppState.requestSeq.attendance) return;

    AppState.attendance.items = Array.isArray(res.data) ? res.data : [];
    AppState.attendance.nextToken = res.nextToken || null;
    AppState.attendance.hasMore = Boolean(res.hasMore);

    renderAttendanceTable();
    updateAttendancePaginationControls();
  } catch (err) {
    if (seq !== AppState.requestSeq.attendance) return;
    document.getElementById("attendance-tbody").innerHTML = `
      <tr>
        <td colspan="8" class="empty-state">
          ${renderEmptyStateHtml("Unable to Load Attendance", err.message || "Check connection and retry.")}
        </td>
      </tr>
    `;
  }
}

function renderAttendanceTable() {
  const items = AppState.attendance.items;
  const tbody = document.getElementById("attendance-tbody");

  if (!items.length) {
    tbody.innerHTML = `
      <tr>
        <td colspan="8" class="empty-state">
          ${renderEmptyStateHtml("No Attendance Records Found", "No attendance logs matched your active filters.")}
        </td>
      </tr>
    `;
    return;
  }

  tbody.innerHTML = items
    .map((item) => {
      const hasCheckinCoords = hasValidGps(item.checkinLat, item.checkinLong);
      const checkinMapUrl = hasCheckinCoords
        ? `https://www.google.com/maps?q=${encodeURIComponent(Number(item.checkinLat))},${encodeURIComponent(Number(item.checkinLong))}`
        : null;

      const hasCheckoutCoords = hasValidGps(item.checkoutLat, item.checkoutLong);
      const checkoutMapUrl = hasCheckoutCoords
        ? `https://www.google.com/maps?q=${encodeURIComponent(Number(item.checkoutLat))},${encodeURIComponent(Number(item.checkoutLong))}`
        : null;

      const duration = calculateWorkingHours(item.checkin, item.checkout);
      const statusClass = String(item.approvalStatus || "pending").toLowerCase();

      return `
        <tr data-row-att-id="${escapeHtml(item.id)}">
          <td>
            <div class="id-copy-wrap" title="${escapeHtml(item.id)}">
              <span>${escapeHtml(shortenId(item.id))}</span>
              <button type="button" class="copy-id-btn" data-copy-text="${escapeHtml(item.id)}" data-copy-label="Attendance ID" title="Copy full ID">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" class="icon-xs">
                  <rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect>
                  <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path>
                </svg>
              </button>
            </div>
          </td>
          <td>${renderEmployeeCellHtml(item.mobile)}</td>
          <td style="font-weight:600;">${escapeHtml(item.attendanceDate || "—")}</td>
          <td>
            <div class="mono" style="font-size:12.5px;margin-bottom:4px;">${escapeHtml(item.checkin || "—")}</div>
            ${
              checkinMapUrl
                ? `<a href="${checkinMapUrl}" target="_blank" rel="noopener noreferrer" class="gps-link">
                     📍 Check-in (${Number(item.checkinLat).toFixed(4)}, ${Number(item.checkinLong).toFixed(4)})
                   </a>`
                : `<span style="color:var(--text-muted);font-size:11.5px;">No GPS pin</span>`
            }
          </td>
          <td>
            <div class="mono" style="font-size:12.5px;margin-bottom:4px;">${escapeHtml(item.checkout || "Not checked out")}</div>
            ${
              checkoutMapUrl
                ? `<a href="${checkoutMapUrl}" target="_blank" rel="noopener noreferrer" class="gps-link">
                     📍 Check-out (${Number(item.checkoutLat).toFixed(4)}, ${Number(item.checkoutLong).toFixed(4)})
                   </a>`
                : `<span style="color:var(--text-muted);font-size:11.5px;">—</span>`
            }
          </td>
          <td>
            <span class="mono" style="font-weight:700;">${escapeHtml(duration)}</span>
          </td>
          <td>
            <span class="status-pill ${escapeHtml(statusClass)}" data-status-badge-att="${escapeHtml(item.id)}">${escapeHtml(item.approvalStatus)}</span>
          </td>
          <td class="text-right">
            <div class="action-btn-group">
              <button type="button" class="btn btn-approve btn-xs" data-quick-att-id="${escapeHtml(item.id)}" data-quick-att-status="approved" ${item.approvalStatus === "approved" ? "disabled" : ""}>Approve</button>
              <button type="button" class="btn btn-reject btn-xs" data-quick-att-id="${escapeHtml(item.id)}" data-quick-att-status="rejected" ${item.approvalStatus === "rejected" ? "disabled" : ""}>Reject</button>
            </div>
          </td>
        </tr>
      `;
    })
    .join("");
}

function updateAttendancePaginationControls() {
  const pageNum = AppState.attendance.tokenStack.length + 1;
  document.getElementById("att-count-label").textContent = AppState.attendance.items.length;
  document.getElementById("att-page-num").textContent = pageNum;
  document.getElementById("att-prev-btn").disabled = AppState.attendance.tokenStack.length === 0;
  document.getElementById("att-next-btn").disabled = !AppState.attendance.hasMore || !AppState.attendance.nextToken;
}

/**
 * Instant Optimistic UI + Live Lambda Call for Attendance Approval
 */
async function handleQuickAttendanceApproval(id, approvalStatus, triggerBtn) {
  const rowContainer = triggerBtn ? triggerBtn.closest("[data-row-att-id]") : null;
  const rowButtons = rowContainer ? rowContainer.querySelectorAll("button[data-quick-att-id]") : [];
  rowButtons.forEach((b) => (b.disabled = true));

  try {
    const res = await callLambdaApi(API_ENDPOINTS.UPDATE_ATTENDANCE, {
      id,
      approvalStatus
    });

    const item = AppState.attendance.items.find((a) => a.id === id);
    if (item) {
      item.approvalStatus = approvalStatus;
    }

    document.querySelectorAll(`[data-status-badge-att="${CSS.escape(id)}"]`).forEach((badge) => {
      badge.className = `status-pill ${approvalStatus}`;
      badge.textContent = approvalStatus;
    });

    showToast(
      "Attendance Updated",
      res.message || `Attendance ${shortenId(id)} marked as ${approvalStatus}.`,
      "success"
    );

    if (AppState.activeTab === "dashboard") {
      await loadDashboardOverview();
    } else {
      await Promise.all([loadAttendance(), refreshSidebarBadges()]);
    }
  } catch (err) {
    rowButtons.forEach((b) => (b.disabled = false));
  }
}

/**
 * ============================================================================
 * 4. USER MANAGEMENT TAB (LIVE DATA)
 * ============================================================================
 */
async function loadUsers() {
  const seq = ++AppState.requestSeq.users;
  renderSkeletonRows("users-tbody", 10, 5);
  try {
    const payload = buildGetUsersPayload(AppState.users);
    const res = await callLambdaApi(API_ENDPOINTS.GET_USERS, payload);

    if (seq !== AppState.requestSeq.users) return;

    AppState.users.items = Array.isArray(res.data) ? res.data : [];
    AppState.users.nextToken = res.nextToken || null;
    AppState.users.hasMore = Boolean(res.hasMore);

    indexUsersIntoLookupMap(AppState.users.items);

    renderUsersTable();
    updateUsersPaginationControls();
  } catch (err) {
    if (seq !== AppState.requestSeq.users) return;
    document.getElementById("users-tbody").innerHTML = `
      <tr>
        <td colspan="10" class="empty-state">
          ${renderEmptyStateHtml("Unable to Load Users", err.message || "Check connection and retry.")}
        </td>
      </tr>
    `;
  }
}

function renderUsersTable() {
  const items = AppState.users.items;
  const tbody = document.getElementById("users-tbody");

  if (!items.length) {
    tbody.innerHTML = `
      <tr>
        <td colspan="10" class="empty-state">
          ${renderEmptyStateHtml("No Users Found", "No employee or admin records matched your filters.")}
        </td>
      </tr>
    `;
    return;
  }

  tbody.innerHTML = items
    .map((user) => {
      const isChecked = Boolean(user.isActive);
      const roleClass = user.accessType === "admin" ? "admin" : "employee";
      const daySalary =
        user.daySalary !== undefined && user.daySalary !== null && user.daySalary !== ""
          ? `₹${escapeHtml(user.daySalary)}`
          : "—";
      const otSalary =
        user.otSalaryPerHour !== undefined && user.otSalaryPerHour !== null && user.otSalaryPerHour !== ""
          ? `₹${escapeHtml(user.otSalaryPerHour)}/hr`
          : "—";
      const advances =
        user.totalAdvances !== undefined && user.totalAdvances !== null && user.totalAdvances !== ""
          ? `₹${escapeHtml(user.totalAdvances)}`
          : "—";
      const workHrs =
        user.workingHours !== undefined && user.workingHours !== null && user.workingHours !== ""
          ? `${escapeHtml(user.workingHours)}h`
          : "—";

      return `
        <tr>
          <td>
            <div class="id-copy-wrap">
              <span class="mono" style="font-weight:700;color:var(--text-primary);">${escapeHtml(user.mobile)}</span>
              <button type="button" class="copy-id-btn" data-copy-text="${escapeHtml(user.mobile)}" data-copy-label="Mobile" title="Copy Mobile">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" class="icon-xs">
                  <rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect>
                  <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path>
                </svg>
              </button>
            </div>
          </td>
          <td style="font-weight:700;font-size:13.5px;">${escapeHtml(user.name || "—")}</td>
          <td>${escapeHtml(user.department || "—")}</td>
          <td>
            <span class="role-badge ${roleClass}">${escapeHtml(user.accessType || "employee")}</span>
          </td>
          <td class="mono" style="font-weight:600;">${daySalary}</td>
          <td class="mono">${otSalary}</td>
          <td class="mono" style="color:var(--amber-text);font-weight:600;">${advances}</td>
          <td class="mono">${workHrs}</td>
          <td>
            <label class="toggle-switch-wrap" title="Click to toggle active status">
              <input
                type="checkbox"
                class="toggle-input"
                data-toggle-user-mobile="${escapeHtml(user.mobile)}"
                ${isChecked ? "checked" : ""}
              />
              <span class="toggle-switch"></span>
              <span class="toggle-label-text" style="color:${isChecked ? "var(--emerald-text)" : "var(--crimson-text)"};">
                ${isChecked ? "Active" : "Inactive"}
              </span>
            </label>
          </td>
          <td class="text-right">
            <button type="button" class="btn btn-outline btn-xs" data-edit-user-mobile="${escapeHtml(user.mobile)}">
              Edit User
            </button>
          </td>
        </tr>
      `;
    })
    .join("");
}

function updateUsersPaginationControls() {
  const pageNum = AppState.users.tokenStack.length + 1;
  document.getElementById("users-count-label").textContent = AppState.users.items.length;
  document.getElementById("users-page-num").textContent = pageNum;
  document.getElementById("users-prev-btn").disabled = AppState.users.tokenStack.length === 0;
  document.getElementById("users-next-btn").disabled = !AppState.users.hasMore || !AppState.users.nextToken;
}

async function handleToggleUserActive(mobile, newIsActive, checkboxEl) {
  const user = AppState.users.items.find((u) => Number(u.mobile) === Number(mobile));
  const payload = {
    mobile: Number(mobile),
    isActive: Boolean(newIsActive)
  };
  if (user) {
    if (user.name !== undefined) payload.name = user.name;
    if (user.department !== undefined) payload.department = user.department;
    if (user.accessType !== undefined) payload.accessType = user.accessType;
    if (user.daySalary !== undefined) payload.daySalary = String(user.daySalary);
    if (user.otSalaryPerHour !== undefined) payload.otSalaryPerHour = String(user.otSalaryPerHour);
    if (user.totalAdvances !== undefined) payload.totalAdvances = String(user.totalAdvances);
    if (user.workingHours !== undefined) payload.workingHours = String(user.workingHours);
  }

  if (checkboxEl) checkboxEl.disabled = true;

  try {
    const res = await callLambdaApi(API_ENDPOINTS.UPDATE_USER, payload);
    if (user) user.isActive = Boolean(newIsActive);
    showToast(
      "User Status Updated",
      res.message || `${formatEmployeeDisplayText(mobile)} is now ${newIsActive ? "Active" : "Inactive"}.`,
      "success"
    );
    renderUsersTable();
  } catch (err) {
    renderUsersTable();
  }
}

function openEditUserModal(mobile) {
  const user = AppState.users.items.find((u) => Number(u.mobile) === Number(mobile));
  if (!user) return;

  const accessType = user.accessType || "employee";
  document.getElementById("edit-user-mobile").value = Number(user.mobile);
  document.getElementById("edit-user-name").value = user.name || "";
  document.getElementById("edit-user-department").value = user.department || "";
  document.getElementById("edit-user-access").value = accessType;
  document.getElementById("edit-user-day-salary").value =
    user.daySalary !== undefined && user.daySalary !== null ? String(user.daySalary) : "";
  document.getElementById("edit-user-ot-salary").value =
    user.otSalaryPerHour !== undefined && user.otSalaryPerHour !== null ? String(user.otSalaryPerHour) : "";
  document.getElementById("edit-user-total-advances").value =
    user.totalAdvances !== undefined && user.totalAdvances !== null ? String(user.totalAdvances) : "0";
  document.getElementById("edit-user-working-hours").value =
    user.workingHours !== undefined && user.workingHours !== null ? String(user.workingHours) : "8";
  document.getElementById("edit-user-active").checked = Boolean(user.isActive);

  const editPassGroup = document.getElementById("edit-user-password-group");
  const editPassInput = document.getElementById("edit-user-password");
  editPassInput.value = "";
  editPassGroup.classList.toggle("hidden", accessType !== "admin");

  openModal("edit-user-modal");
}

/**
 * ============================================================================
 * INTERACTIVE ZOOMABLE IMAGE LIGHTBOX / CAROUSEL
 * ============================================================================
 */
function openLightboxForWorkEntry(workId, startIndex = 0) {
  const item = findWorkEntryById(workId);
  const safeImages = (item && Array.isArray(item.images) ? item.images : [])
    .map(sanitizeHttpUrl)
    .filter(Boolean);

  if (!safeImages.length) {
    showToast("No Photos", "This work entry has no valid S3 photo URLs.", "info");
    return;
  }

  AppState.lightbox.images = safeImages;
  AppState.lightbox.currentIndex = Math.min(Math.max(0, Number(startIndex) || 0), safeImages.length - 1);
  AppState.lightbox.caption = `${formatEmployeeDisplayText(item.mobile)} • ${item.workDate || ""} — ${item.description || ""}`;
  AppState.lightbox.zoomed = false;

  renderLightboxSlide();
  openModal("lightbox-modal");
}

function renderLightboxSlide() {
  const { images, currentIndex, caption, zoomed } = AppState.lightbox;
  if (!images.length) return;

  const currentUrl = sanitizeHttpUrl(images[currentIndex]) || "#";
  const wrapper = document.getElementById("lightbox-image-wrapper");
  wrapper.classList.toggle("zoomed", Boolean(zoomed));

  document.getElementById("lightbox-main-img").src = currentUrl === "#" ? "" : currentUrl;
  document.getElementById("lightbox-counter").textContent = `${currentIndex + 1} / ${images.length}`;
  document.getElementById("lightbox-caption").textContent = caption;
  document.getElementById("lightbox-open-raw").href = currentUrl;

  const thumbsContainer = document.getElementById("lightbox-thumbnails");
  thumbsContainer.innerHTML = images
    .map(
      (url, idx) => `
      <img
        src="${escapeHtml(sanitizeHttpUrl(url))}"
        alt="Thumb ${idx + 1}"
        class="lightbox-thumb ${idx === currentIndex ? "active" : ""}"
        data-lightbox-goto="${idx}"
      />
    `
    )
    .join("");
}

function toggleLightboxZoom() {
  AppState.lightbox.zoomed = !AppState.lightbox.zoomed;
  document
    .getElementById("lightbox-image-wrapper")
    .classList.toggle("zoomed", AppState.lightbox.zoomed);
}

/**
 * ============================================================================
 * MODAL, BODY SCROLL LOCK & NAVIGATION CONTROLLERS
 * ============================================================================
 */
function syncBodyScrollLock() {
  const anyModalOpen = document.querySelector(".modal-overlay:not(.hidden)") !== null;
  const mobileSidebarOpen = document.getElementById("sidebar").classList.contains("mobile-open");
  document.body.classList.toggle("no-scroll", anyModalOpen || mobileSidebarOpen);
}

function openModal(modalId) {
  const el = document.getElementById(modalId);
  if (el) {
    el.classList.remove("hidden");
    syncBodyScrollLock();
  }
}

function closeModal(modalId) {
  const el = document.getElementById(modalId);
  if (el) {
    el.classList.add("hidden");
    syncBodyScrollLock();
  }
}

const TAB_META = {
  dashboard: {
    title: "Dashboard Overview",
    subtitle: "Real-time field workforce metrics, attendance & work logs"
  },
  "work-entries": {
    title: "Work Entries Management",
    subtitle: "Inspect GPS coordinates, S3 site photos & verify field work submissions"
  },
  attendance: {
    title: "Attendance Approvals",
    subtitle: "Verify check-in/out timestamps, GPS pins & total working hours"
  },
  users: {
    title: "User Management",
    subtitle: "Manage employees & portal administrators, departments and active status"
  }
};

function switchTab(tabId) {
  if (!TAB_META[tabId]) return;
  AppState.activeTab = tabId;

  document.querySelectorAll(".nav-item[data-tab]").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.tab === tabId);
  });

  document.querySelectorAll(".tab-view").forEach((section) => {
    section.classList.toggle("active", section.id === `tab-${tabId}`);
  });

  document.getElementById("page-title").textContent = TAB_META[tabId].title;
  document.getElementById("page-subtitle").textContent = TAB_META[tabId].subtitle;

  document.getElementById("sidebar").classList.remove("mobile-open");
  document.getElementById("sidebar-backdrop").classList.add("hidden");
  syncBodyScrollLock();

  if (tabId === "dashboard") loadDashboardOverview();
  if (tabId === "work-entries") loadWorkEntries();
  if (tabId === "attendance") loadAttendance();
  if (tabId === "users") loadUsers();
}

/**
 * ============================================================================
 * THEME MANAGEMENT
 * ============================================================================
 */
function initTheme() {
  const savedTheme = localStorage.getItem(STORAGE_KEYS.THEME) || "dark";
  applyTheme(savedTheme);
}

function applyTheme(theme) {
  document.documentElement.setAttribute("data-theme", theme);
  localStorage.setItem(STORAGE_KEYS.THEME, theme);
  const sunIcon = document.getElementById("theme-icon-sun");
  const moonIcon = document.getElementById("theme-icon-moon");
  if (theme === "dark") {
    sunIcon.classList.remove("hidden");
    moonIcon.classList.add("hidden");
  } else {
    sunIcon.classList.add("hidden");
    moonIcon.classList.remove("hidden");
  }
}

/**
 * ============================================================================
 * EVENT LISTENERS & DOM WIRING
 * ============================================================================
 */
document.addEventListener("DOMContentLoaded", () => {
  initTheme();
  validateSessionOnLoad();

  // Login & Logout
  document.getElementById("login-form").addEventListener("submit", handleAdminLogin);
  document.getElementById("logout-btn").addEventListener("click", handleAdminLogout);

  // Sidebar Tab Navigation
  document.querySelectorAll(".nav-item[data-tab]").forEach((btn) => {
    btn.addEventListener("click", () => switchTab(btn.dataset.tab));
  });

  document.querySelectorAll("[data-goto-tab]").forEach((el) => {
    el.addEventListener("click", () => switchTab(el.dataset.gotoTab));
  });

  // Sidebar Collapse Toggle
  document.getElementById("sidebar-collapse-btn").addEventListener("click", () => {
    document.getElementById("sidebar").classList.toggle("collapsed");
  });

  // Mobile Menu Open/Close
  document.getElementById("mobile-menu-btn").addEventListener("click", () => {
    document.getElementById("sidebar").classList.add("mobile-open");
    document.getElementById("sidebar-backdrop").classList.remove("hidden");
    syncBodyScrollLock();
  });

  document.getElementById("sidebar-backdrop").addEventListener("click", () => {
    document.getElementById("sidebar").classList.remove("mobile-open");
    document.getElementById("sidebar-backdrop").classList.add("hidden");
    syncBodyScrollLock();
  });

  // Theme Toggle
  document.getElementById("theme-toggle-btn").addEventListener("click", () => {
    const current = document.documentElement.getAttribute("data-theme") || "dark";
    applyTheme(current === "dark" ? "light" : "dark");
  });

  // Global Refresh Button
  document.getElementById("global-refresh-btn").addEventListener("click", async () => {
    const icon = document.getElementById("refresh-icon");
    icon.classList.add("spin");
    await syncEmployeeDirectoryMap();
    switchTab(AppState.activeTab);
    setTimeout(() => icon.classList.remove("spin"), 500);
    showToast("Refreshed", `Reloaded live data for ${TAB_META[AppState.activeTab].title}`, "info");
  });

  // =========================================================================
  // WORK ENTRIES CONTROLS
  // =========================================================================
  document.getElementById("apply-work-filters-btn").addEventListener("click", () => {
    const rawMobile = document.getElementById("filter-work-mobile").value.trim();
    if (rawMobile !== "" && !/^\d{10,15}$/.test(rawMobile)) {
      showToast("Invalid Mobile Filter", "Please enter a valid 10 to 15-digit mobile number.", "error");
      return;
    }
    AppState.work.filters.approval = document.getElementById("filter-work-approval").value;
    AppState.work.filters.workDate = document.getElementById("filter-work-date").value;
    AppState.work.filters.mobile = rawMobile;
    AppState.work.currentToken = null;
    AppState.work.tokenStack = [];
    loadWorkEntries();
  });

  document.getElementById("clear-work-filters-btn").addEventListener("click", () => {
    document.getElementById("filter-work-approval").value = "";
    document.getElementById("filter-work-date").value = "";
    document.getElementById("filter-work-mobile").value = "";
    AppState.work.filters = { approval: "", workDate: "", mobile: "" };
    AppState.work.currentToken = null;
    AppState.work.tokenStack = [];
    loadWorkEntries();
  });

  document.getElementById("work-view-table-btn").addEventListener("click", () => {
    AppState.workViewMode = "table";
    document.getElementById("work-view-table-btn").classList.add("active");
    document.getElementById("work-view-grid-btn").classList.remove("active");
    document.getElementById("work-table-container").classList.remove("hidden");
    document.getElementById("work-grid-container").classList.add("hidden");
  });

  document.getElementById("work-view-grid-btn").addEventListener("click", () => {
    AppState.workViewMode = "grid";
    document.getElementById("work-view-grid-btn").classList.add("active");
    document.getElementById("work-view-table-btn").classList.remove("active");
    document.getElementById("work-grid-container").classList.remove("hidden");
    document.getElementById("work-table-container").classList.add("hidden");
  });

  document.getElementById("work-limit-select").addEventListener("change", (e) => {
    AppState.work.limit = Number(e.target.value) || 20;
    AppState.work.currentToken = null;
    AppState.work.tokenStack = [];
    loadWorkEntries();
  });

  document.getElementById("work-next-btn").addEventListener("click", () => {
    if (!AppState.work.hasMore || !AppState.work.nextToken) return;
    AppState.work.tokenStack.push(AppState.work.currentToken);
    AppState.work.currentToken = AppState.work.nextToken;
    loadWorkEntries();
  });

  document.getElementById("work-prev-btn").addEventListener("click", () => {
    if (AppState.work.tokenStack.length === 0) return;
    AppState.work.currentToken = AppState.work.tokenStack.pop();
    loadWorkEntries();
  });

  document.getElementById("export-work-csv-btn").addEventListener("click", () => {
    const headers = [
      "workId",
      "employeeName",
      "mobile",
      "workDate",
      "createdAt",
      "description",
      "lat",
      "long",
      "imagesCount",
      "approval"
    ];
    const rows = AppState.work.items.map((w) => [
      w.workId,
      getEmployeeName(w.mobile) || "",
      w.mobile,
      w.workDate || "",
      w.createdAt || "",
      w.description || "",
      w.lat ?? "",
      w.long ?? "",
      Array.isArray(w.images) ? w.images.length : 0,
      w.approval || ""
    ]);
    exportToCsv("guru_work_entries", headers, rows);
  });

  document.getElementById("edit-work-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const saveBtn = document.getElementById("save-work-btn");
    const workId = document.getElementById("edit-work-id").value;
    const approval = document.getElementById("edit-work-approval").value;
    const description = document.getElementById("edit-work-description").value.trim();

    saveBtn.disabled = true;
    try {
      const res = await callLambdaApi(API_ENDPOINTS.UPDATE_WORK_ENTRY, {
        workId,
        approval,
        description
      });
      closeModal("edit-work-modal");
      showToast("Work Entry Updated", res.message || "Work entry updated successfully.", "success");
      await Promise.all([loadWorkEntries(), refreshSidebarBadges()]);
    } catch (err) {
      console.error("Save work entry error:", err);
    } finally {
      saveBtn.disabled = false;
    }
  });

  // =========================================================================
  // ATTENDANCE CONTROLS
  // =========================================================================
  document.getElementById("apply-att-filters-btn").addEventListener("click", () => {
    const rawMobile = document.getElementById("filter-att-mobile").value.trim();
    if (rawMobile !== "" && !/^\d{10,15}$/.test(rawMobile)) {
      showToast("Invalid Mobile Filter", "Please enter a valid 10 to 15-digit mobile number.", "error");
      return;
    }
    AppState.attendance.filters.approvalStatus = document.getElementById("filter-att-status").value;
    AppState.attendance.filters.attendanceDate = document.getElementById("filter-att-date").value;
    AppState.attendance.filters.mobile = rawMobile;
    AppState.attendance.currentToken = null;
    AppState.attendance.tokenStack = [];
    loadAttendance();
  });

  document.getElementById("clear-att-filters-btn").addEventListener("click", () => {
    document.getElementById("filter-att-status").value = "";
    document.getElementById("filter-att-date").value = "";
    document.getElementById("filter-att-mobile").value = "";
    AppState.attendance.filters = { approvalStatus: "", attendanceDate: "", mobile: "" };
    AppState.attendance.currentToken = null;
    AppState.attendance.tokenStack = [];
    loadAttendance();
  });

  document.getElementById("att-limit-select").addEventListener("change", (e) => {
    AppState.attendance.limit = Number(e.target.value) || 20;
    AppState.attendance.currentToken = null;
    AppState.attendance.tokenStack = [];
    loadAttendance();
  });

  document.getElementById("att-next-btn").addEventListener("click", () => {
    if (!AppState.attendance.hasMore || !AppState.attendance.nextToken) return;
    AppState.attendance.tokenStack.push(AppState.attendance.currentToken);
    AppState.attendance.currentToken = AppState.attendance.nextToken;
    loadAttendance();
  });

  document.getElementById("att-prev-btn").addEventListener("click", () => {
    if (AppState.attendance.tokenStack.length === 0) return;
    AppState.attendance.currentToken = AppState.attendance.tokenStack.pop();
    loadAttendance();
  });

  document.getElementById("export-att-csv-btn").addEventListener("click", () => {
    const headers = [
      "id",
      "employeeName",
      "mobile",
      "attendanceDate",
      "checkin",
      "checkinLat",
      "checkinLong",
      "checkout",
      "checkoutLat",
      "checkoutLong",
      "workingHours",
      "approvalStatus"
    ];
    const rows = AppState.attendance.items.map((a) => [
      a.id,
      getEmployeeName(a.mobile) || "",
      a.mobile,
      a.attendanceDate || "",
      a.checkin || "",
      a.checkinLat ?? "",
      a.checkinLong ?? "",
      a.checkout || "",
      a.checkoutLat ?? "",
      a.checkoutLong ?? "",
      calculateWorkingHours(a.checkin, a.checkout),
      a.approvalStatus || ""
    ]);
    exportToCsv("guru_attendance_records", headers, rows);
  });

  // =========================================================================
  // USER MANAGEMENT CONTROLS
  // =========================================================================
  document.getElementById("apply-user-filters-btn").addEventListener("click", () => {
    AppState.users.filters.department = document.getElementById("filter-user-dept").value.trim();
    AppState.users.filters.isActive = document.getElementById("filter-user-active").value;
    AppState.users.filters.accessType = document.getElementById("filter-user-access").value;
    AppState.users.currentToken = null;
    AppState.users.tokenStack = [];
    loadUsers();
  });

  document.getElementById("clear-user-filters-btn").addEventListener("click", () => {
    document.getElementById("filter-user-dept").value = "";
    document.getElementById("filter-user-active").value = "";
    document.getElementById("filter-user-access").value = "";
    AppState.users.filters = { department: "", isActive: "", accessType: "" };
    AppState.users.currentToken = null;
    AppState.users.tokenStack = [];
    loadUsers();
  });

  document.getElementById("users-limit-select").addEventListener("change", (e) => {
    AppState.users.limit = Number(e.target.value) || 20;
    AppState.users.currentToken = null;
    AppState.users.tokenStack = [];
    loadUsers();
  });

  document.getElementById("users-next-btn").addEventListener("click", () => {
    if (!AppState.users.hasMore || !AppState.users.nextToken) return;
    AppState.users.tokenStack.push(AppState.users.currentToken);
    AppState.users.currentToken = AppState.users.nextToken;
    loadUsers();
  });

  document.getElementById("users-prev-btn").addEventListener("click", () => {
    if (AppState.users.tokenStack.length === 0) return;
    AppState.users.currentToken = AppState.users.tokenStack.pop();
    loadUsers();
  });

  document.getElementById("export-users-csv-btn").addEventListener("click", () => {
    const headers = [
      "mobile",
      "name",
      "department",
      "accessType",
      "daySalary",
      "otSalaryPerHour",
      "totalAdvances",
      "workingHours",
      "isActive"
    ];
    const rows = AppState.users.items.map((u) => [
      u.mobile,
      u.name || "",
      u.department || "",
      u.accessType || "",
      u.daySalary ?? "",
      u.otSalaryPerHour ?? "",
      u.totalAdvances ?? "",
      u.workingHours ?? "",
      Boolean(u.isActive)
    ]);
    exportToCsv("guru_users_directory", headers, rows);
  });

  // "+ Add New User" Modal & Dynamic Admin Password Field
  const addUserAccessSelect = document.getElementById("add-user-access");
  const addUserPasswordGroup = document.getElementById("add-user-password-group");
  const addUserPasswordInput = document.getElementById("add-user-password");

  addUserAccessSelect.addEventListener("change", () => {
    const isAdmin = addUserAccessSelect.value === "admin";
    addUserPasswordGroup.classList.toggle("hidden", !isAdmin);
    addUserPasswordInput.required = isAdmin;
    if (!isAdmin) addUserPasswordInput.value = "";
  });

  // Edit User Modal Dynamic Admin Password Field
  const editUserAccessSelect = document.getElementById("edit-user-access");
  const editUserPasswordGroup = document.getElementById("edit-user-password-group");
  const editUserPasswordInput = document.getElementById("edit-user-password");

  editUserAccessSelect.addEventListener("change", () => {
    const isAdmin = editUserAccessSelect.value === "admin";
    editUserPasswordGroup.classList.toggle("hidden", !isAdmin);
    if (!isAdmin) editUserPasswordInput.value = "";
  });

  document.getElementById("open-add-user-btn").addEventListener("click", () => {
    document.getElementById("add-user-form").reset();
    document.getElementById("add-user-total-advances").value = "0";
    document.getElementById("add-user-working-hours").value = "8";
    addUserPasswordGroup.classList.add("hidden");
    addUserPasswordInput.required = false;
    openModal("add-user-modal");
  });

  document.getElementById("add-user-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const createBtn = document.getElementById("create-user-submit-btn");
    const rawMobile = document.getElementById("add-user-mobile").value.trim();
    const name = document.getElementById("add-user-name").value.trim();
    const department = document.getElementById("add-user-department").value.trim();
    const accessType = document.getElementById("add-user-access").value;
    const daySalary = String(document.getElementById("add-user-day-salary").value.trim());
    const otSalaryPerHour = String(document.getElementById("add-user-ot-salary").value.trim());
    const totalAdvances = String(document.getElementById("add-user-total-advances").value.trim());
    const workingHours = String(document.getElementById("add-user-working-hours").value.trim());
    const isActive = document.getElementById("add-user-active").checked;
    const password = document.getElementById("add-user-password").value.trim();

    if (!/^\d{10,15}$/.test(rawMobile)) {
      showToast("Invalid Mobile", "Please enter a valid 10 to 15-digit mobile number.", "error");
      return;
    }

    if (accessType === "admin" && password.length < 4) {
      showToast("Invalid Password", "Admin password must be at least 4 characters.", "error");
      return;
    }

    const mobile = Number(rawMobile);
    const payload = {
      mobile,
      name,
      accessType,
      department,
      daySalary,
      otSalaryPerHour,
      totalAdvances,
      workingHours,
      isActive
    };
    if (accessType === "admin") {
      payload.password = password;
    }

    createBtn.disabled = true;
    try {
      const res = await callLambdaApi(API_ENDPOINTS.ADD_USER, payload);
      indexUsersIntoLookupMap([{ mobile, name }]);
      closeModal("add-user-modal");
      showToast("User Added", res.message || `Created ${name} (${mobile})`, "success");
      await Promise.all([loadUsers(), refreshSidebarBadges()]);
    } catch (err) {
      console.error("Add user error:", err);
    } finally {
      createBtn.disabled = false;
    }
  });

  // Edit User Modal Submit
  document.getElementById("edit-user-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const saveBtn = document.getElementById("save-user-submit-btn");
    const mobile = Number(document.getElementById("edit-user-mobile").value);
    const name = document.getElementById("edit-user-name").value.trim();
    const department = document.getElementById("edit-user-department").value.trim();
    const accessType = document.getElementById("edit-user-access").value;
    const daySalary = String(document.getElementById("edit-user-day-salary").value.trim());
    const otSalaryPerHour = String(document.getElementById("edit-user-ot-salary").value.trim());
    const totalAdvances = String(document.getElementById("edit-user-total-advances").value.trim());
    const workingHours = String(document.getElementById("edit-user-working-hours").value.trim());
    const isActive = document.getElementById("edit-user-active").checked;
    const newPassword = document.getElementById("edit-user-password").value.trim();

    const payload = {
      mobile,
      name,
      accessType,
      department,
      daySalary,
      otSalaryPerHour,
      totalAdvances,
      workingHours,
      isActive
    };

    if (accessType === "admin" && newPassword !== "") {
      if (newPassword.length < 4) {
        showToast("Invalid Password", "New admin password must be at least 4 characters.", "error");
        return;
      }
      payload.password = newPassword;
    }

    saveBtn.disabled = true;
    try {
      const res = await callLambdaApi(API_ENDPOINTS.UPDATE_USER, payload);
      indexUsersIntoLookupMap([{ mobile, name }]);
      closeModal("edit-user-modal");
      showToast("User Updated", res.message || `Updated ${name} (${mobile})`, "success");
      await loadUsers();
    } catch (err) {
      console.error("Edit user error:", err);
    } finally {
      saveBtn.disabled = false;
    }
  });

  // =========================================================================
  // LIGHTBOX CONTROLS
  // =========================================================================
  document.getElementById("lightbox-prev-btn").addEventListener("click", () => {
    const len = AppState.lightbox.images.length;
    if (!len) return;
    AppState.lightbox.currentIndex = (AppState.lightbox.currentIndex - 1 + len) % len;
    AppState.lightbox.zoomed = false;
    renderLightboxSlide();
  });

  document.getElementById("lightbox-next-btn").addEventListener("click", () => {
    const len = AppState.lightbox.images.length;
    if (!len) return;
    AppState.lightbox.currentIndex = (AppState.lightbox.currentIndex + 1) % len;
    AppState.lightbox.zoomed = false;
    renderLightboxSlide();
  });

  document.getElementById("lightbox-zoom-btn").addEventListener("click", toggleLightboxZoom);
  document.getElementById("lightbox-main-img").addEventListener("click", toggleLightboxZoom);

  // =========================================================================
  // GLOBAL DELEGATED CLICK & CHANGE HANDLERS
  // =========================================================================
  document.body.addEventListener("click", (e) => {
    const closeTrigger = e.target.closest("[data-close-modal]");
    if (closeTrigger) {
      closeModal(closeTrigger.dataset.closeModal);
      return;
    }
    if (e.target.classList.contains("modal-overlay")) {
      e.target.classList.add("hidden");
      syncBodyScrollLock();
      return;
    }

    const copyBtn = e.target.closest("[data-copy-text]");
    if (copyBtn) {
      copyToClipboard(copyBtn.dataset.copyText, copyBtn.dataset.copyLabel || "ID");
      return;
    }

    const quickWorkBtn = e.target.closest("[data-quick-work-id]");
    if (quickWorkBtn) {
      handleQuickWorkApproval(
        quickWorkBtn.dataset.quickWorkId,
        quickWorkBtn.dataset.quickWorkStatus,
        quickWorkBtn
      );
      return;
    }

    const editWorkBtn = e.target.closest("[data-edit-work-id]");
    if (editWorkBtn) {
      openEditWorkModal(editWorkBtn.dataset.editWorkId);
      return;
    }

    const lightboxBtn = e.target.closest("[data-lightbox-workid]");
    if (lightboxBtn) {
      const idx = lightboxBtn.dataset.lightboxIdx ? Number(lightboxBtn.dataset.lightboxIdx) : 0;
      openLightboxForWorkEntry(lightboxBtn.dataset.lightboxWorkid, idx);
      return;
    }

    const thumbEl = e.target.closest("[data-lightbox-goto]");
    if (thumbEl) {
      AppState.lightbox.currentIndex = Number(thumbEl.dataset.lightboxGoto);
      AppState.lightbox.zoomed = false;
      renderLightboxSlide();
      return;
    }

    const quickAttBtn = e.target.closest("[data-quick-att-id]");
    if (quickAttBtn) {
      handleQuickAttendanceApproval(
        quickAttBtn.dataset.quickAttId,
        quickAttBtn.dataset.quickAttStatus,
        quickAttBtn
      );
      return;
    }

    const editUserBtn = e.target.closest("[data-edit-user-mobile]");
    if (editUserBtn) {
      openEditUserModal(editUserBtn.dataset.editUserMobile);
      return;
    }
  });

  document.body.addEventListener("change", (e) => {
    const toggleInput = e.target.closest("[data-toggle-user-mobile]");
    if (toggleInput) {
      handleToggleUserActive(
        toggleInput.dataset.toggleUserMobile,
        toggleInput.checked,
        toggleInput
      );
    }
  });

  document.addEventListener("keydown", (e) => {
    const lightboxOpen = !document.getElementById("lightbox-modal").classList.contains("hidden");
    if (lightboxOpen) {
      if (e.key === "ArrowLeft") document.getElementById("lightbox-prev-btn").click();
      if (e.key === "ArrowRight") document.getElementById("lightbox-next-btn").click();
    }
    if (e.key === "Escape") {
      document.querySelectorAll(".modal-overlay:not(.hidden)").forEach((m) => m.classList.add("hidden"));
      syncBodyScrollLock();
    }
  });
});
