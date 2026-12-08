// public/js/audit-log.js
import { db, insertAuditLog } from "../../js/firestore.js";
import { 
  collection, 
  getDocs, 
  query, 
  where, 
  orderBy, 
  limit,
  Timestamp 
} from "https://www.gstatic.com/firebasejs/10.8.0/firebase-firestore.js";

window.currentUser = null;
let isSearchingLogs = false;

// ============================================================================
// 🚀 1. เริ่มต้นทำงานและตรวจสอบสิทธิ์
// ============================================================================
document.addEventListener("DOMContentLoaded", async () => {
  if (!verifyPageAccess("AuditLogSection")) return;

  document.getElementById("btnLogout").addEventListener("click", handleLogout);

  await loadUserDropdownOptions();
  await searchAuditLogs();
});

function verifyPageAccess(requiredOption) {
  const rawUser = sessionStorage.getItem("atom_line_user");
  if (!rawUser) {
    window.location.href = "../login.html";
    return false;
  }

  try {
    const user = JSON.parse(rawUser);
    const role = (user.role || "").toLowerCase();
    const allowedList = (user.allowedOptions || []).map(opt => opt.toLowerCase());

    const hasAccess = role === "admin" || 
                      allowedList.includes("all") || 
                      allowedList.includes(requiredOption.toLowerCase());

    if (!hasAccess) {
      alert("❌ คุณไม่มีสิทธิ์เข้าใช้งานหน้าค้นหา Audit Logs");
      window.location.href = "index.html";
      return false;
    }

    window.currentUser = user;
    document.getElementById("headerUserName").textContent = user.name || "ผู้ใช้งาน";
    document.getElementById("headerUserRole").textContent = user.role || "staff";
    if (user.picture) document.getElementById("headerUserImg").src = user.picture;

    const profileBox = document.getElementById("userHeaderProfile");
    profileBox.classList.remove("d-none");
    profileBox.classList.add("d-flex");
    return true;
  } catch (err) {
    window.location.href = "../login.html";
    return false;
  }
}

async function handleLogout() {
  if (!confirm("ต้องการออกจากระบบใช่หรือไม่?")) return;
  if (window.currentUser) {
    await insertAuditLog("LOGOUT", "ผู้ใช้งานกดออกจากระบบ", window.currentUser);
  }
  sessionStorage.removeItem("atom_line_user");
  window.location.href = "../login.html";
}

// ============================================================================
// 👥 2. โหลดรายชื่อผู้ใช้งานใส่ Dropdown (#searchUser)
// ============================================================================
async function loadUserDropdownOptions() {
  const selectEl = document.getElementById("searchUser");
  if (!selectEl) return;

  const userNamesSet = new Set();

  try {
    // ดึงรายชื่อบัญชี LINE (user_name) ที่มีประวัติการใช้งานจริงใน audit_logs
    const q = query(collection(db, "audit_logs"), orderBy("timestamp", "desc"), limit(500));
    const logsSnap = await getDocs(q);
    logsSnap.forEach(docSnap => {
      const data = docSnap.data() || {};
      const uname = (data.user_name || "").toString().trim();
      if (uname) userNamesSet.add(uname);
    });
  } catch (err) {
    console.warn("⚠️ โหลดรายชื่อจาก audit_logs ไม่สำเร็จ:", err);
  }

  // เรียงตามตัวอักษรภาษาไทย/อังกฤษ
  const sortedNames = Array.from(userNamesSet).sort((a, b) => a.localeCompare(b, "th"));

  let optionsHtml = `<option value="">-- ผู้ใช้งานทั้งหมด --</option>`;
  sortedNames.forEach(uname => {
    optionsHtml += `<option value="${escapeHtml(uname)}">${escapeHtml(uname)}</option>`;
  });

  selectEl.innerHTML = optionsHtml;
}

// ============================================================================
// 🔍 3. ค้นหาและแสดงผล Audit Logs จาก Firestore (getAuditLogsDev)
// ============================================================================
async function searchAuditLogs() {
  if (isSearchingLogs) return;

  const searchUserName = document.getElementById('searchUser')?.value || "";
  const searchDate = document.getElementById('searchDate')?.value || "";
  const tbody = document.getElementById('auditLogTableBody');
  const btn = document.getElementById('btnSearchLogs');
  const originalBtnHtml = btn ? btn.innerHTML : "";

  isSearchingLogs = true;
  if (btn) {
    btn.disabled = true;
    btn.innerHTML = `<span class="spinner-border spinner-border-sm"></span>`;
  }
  if (tbody) {
    tbody.innerHTML = `
      <tr>
        <td colspan="2" class="text-center py-4">
          <div class="spinner-border text-primary" role="status"></div>
          <div class="mt-2 text-muted">กำลังค้นหาข้อมูล...</div>
        </td>
      </tr>`;
  }

  try {
    const logs = await getAuditLogsDev(searchUserName, searchDate);

    syncDropdownWithLogs(logs);

    if (!logs || logs.length === 0) {
      tbody.innerHTML = '<tr><td colspan="2" class="text-center text-danger py-4">❌ ไม่พบข้อมูลที่ตรงกับเงื่อนไข</td></tr>';
      return;
    }

    let html = '';
    logs.forEach(item => {
      const formattedThai = formatThaiDateTime(item.dateObj, item.rawTimestamp);
      const bkkIsoLike = formatBangkokIsoString(item.dateObj);
      const badgeClass = getActionBadgeClass(item.action);

      html += `
        <tr>
          <td class="fw-bold text-secondary small text-nowrap">
            <div class="text-dark">${escapeHtml(formattedThai)} น.</div>
            <div class="text-muted fw-normal" style="font-size: 11px;">${escapeHtml(bkkIsoLike)}</div>
          </td>
          <td>
            <span class="badge ${badgeClass} mb-1">${escapeHtml(item.action || 'ACTION')}</span>
            <div class="text-dark">${escapeHtml(item.details || '-')}</div>
            <small class="text-muted">👤 บัญชี LINE: <b>${escapeHtml(item.user_name || '-')}</b></small>
          </td>
        </tr>
      `;
    });

    tbody.innerHTML = html;
  } catch (err) {
    console.error("❌ searchAuditLogs Error:", err);
    if (tbody) {
      tbody.innerHTML = `<tr><td colspan="2" class="text-center text-danger py-4">เกิดข้อผิดพลาด: ${escapeHtml(err.message)}</td></tr>`;
    }
  } finally {
    isSearchingLogs = false;
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = originalBtnHtml;
    }
  }
}

async function getAuditLogsDev(searchUserName, searchDate) {
  try {
    const logsRef = collection(db, "audit_logs");
    const cleanUserName = (searchUserName || "").trim().toLowerCase();
    const cleanDate = (searchDate || "").trim();
    let q;

    if (cleanDate) {
      // กรองช่วงวันที่ 00:00:00 - 23:59:59 (เวลาไทย) ใน Firestore โดยตรง
      const startOfDay = new Date(`${cleanDate}T00:00:00+07:00`);
      const endOfDay = new Date(`${cleanDate}T23:59:59.999+07:00`);
      q = query(
        logsRef,
        where("timestamp", ">=", Timestamp.fromDate(startOfDay)),
        where("timestamp", "<=", Timestamp.fromDate(endOfDay)),
        orderBy("timestamp", "desc")
      );
    } else {
      // กรณีไม่ระบุวันที่ ให้ดึง 500 รายการล่าสุดเสมอ แล้วค่อยกรองชื่อใน JS
      q = query(
        logsRef,
        orderBy("timestamp", "desc"),
        limit(500)
      );
    }

    const snap = await getDocs(q);
    const results = [];

    snap.forEach(docSnap => {
      const fields = docSnap.data() || {};
      const userName = (fields.user_name || "").toString().trim();
      const dateObj = parseFirestoreDate(fields.timestamp);
      const docDateStr = dateObj ? toBangkokDateStr(dateObj) : "";

      const matchUser = cleanUserName ? (userName.toLowerCase() === cleanUserName) : true;
      const matchDate = cleanDate ? (docDateStr === cleanDate) : true;

      if (matchUser && matchDate) {
        results.push({
          dateObj,
          rawTimestamp: fields.timestamp,
          action: (fields.action || "").toString(),
          details: (fields.details || "").toString(),
          user_name: userName,
          user_id: (fields.user_id || "").toString().trim()
        });
      }
    });

    return results.sort((a, b) => (b.dateObj?.getTime() || 0) - (a.dateObj?.getTime() || 0));
  } catch (e) {
    console.error("❌ Exception ใน getAuditLogsDev:", e);
    return [];
  }
}

function resetAuditFilters() {
  const userEl = document.getElementById("searchUser");
  const dateEl = document.getElementById("searchDate");
  if (userEl) userEl.value = "";
  if (dateEl) dateEl.value = "";
  searchAuditLogs();
}

function syncDropdownWithLogs(logs) {
  const selectEl = document.getElementById("searchUser");
  if (!selectEl || !Array.isArray(logs)) return;

  const existingValues = new Set(Array.from(selectEl.options).map(o => o.value));
  logs.forEach(log => {
    const uname = (log.user_name || "").trim();
    if (uname && !existingValues.has(uname)) {
      existingValues.add(uname);
      const opt = document.createElement("option");
      opt.value = uname;
      opt.textContent = uname;
      selectEl.appendChild(opt);
    }
  });
}

// ============================================================================
// 🛠️ Helper Utilities
// ============================================================================
function parseFirestoreDate(rawTs) {
  if (!rawTs) return null;
  if (typeof rawTs.toDate === "function") return rawTs.toDate();
  if (rawTs instanceof Date) return isNaN(rawTs.getTime()) ? null : rawTs;
  if (typeof rawTs === "object" && typeof rawTs.seconds === "number") {
    return new Date(rawTs.seconds * 1000);
  }
  const d = new Date(rawTs);
  return isNaN(d.getTime()) ? null : d;
}

function toBangkokDateStr(dateObj) {
  if (!dateObj) return "";
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Bangkok",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).format(dateObj);
}

function formatThaiDateTime(dateObj, fallbackRaw) {
  if (!dateObj) return fallbackRaw ? String(fallbackRaw) : "-";
  return new Intl.DateTimeFormat("th-TH", {
    timeZone: "Asia/Bangkok",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false
  }).format(dateObj);
}

function formatBangkokIsoString(dateObj) {
  if (!dateObj) return "-";
  const dStr = toBangkokDateStr(dateObj);
  const tStr = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Bangkok",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false
  }).format(dateObj);
  return `${dStr} ${tStr} (+07:00)`;
}

function getActionBadgeClass(action) {
  const act = (action || "").toUpperCase();
  if (act.includes("DELETE") || act.includes("REMOVE")) return "bg-danger text-white";
  if (act.includes("SAVE") || act.includes("VERIFY") || act.includes("CREATE") || act.includes("UPLOAD")) return "bg-success text-white";
  if (act.includes("LOGIN") || act.includes("LOGOUT")) return "bg-secondary text-white";
  return "bg-info text-dark";
}

function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

// ผูกฟังก์ชันเข้า window
window.searchAuditLogs = searchAuditLogs;
window.resetAuditFilters = resetAuditFilters;