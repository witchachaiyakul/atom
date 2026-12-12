// public/back-office/js/expense-summary.js
import { db, insertAuditLog } from "../../js/firestore.js";
import { 
  collection, 
  doc,
  getDocs,
  query,
  where
} from "https://www.gstatic.com/firebasejs/10.8.0/firebase-firestore.js";

window.currentUser = null;
let isSearching = false;

let currentExpenseGroupedMap = new Map();
let currentExpenseUnpaidList = [];
let currentCashoutGroupedMap = new Map();
let currentCashoutDebtList = [];
let currentFilterLabel = "";

const CASH_OUT_STORES = [
  "Atom",
  "Atom_Beach",
  "Good_Time",
  "Paradise",
  "Tiger_King_Bar_&_Bistro"
];

const THAI_MONTHS = {
  "01": "มกราคม", "02": "กุมภาพันธ์", "03": "มีนาคม", "04": "เมษายน",
  "05": "พฤษภาคม", "06": "มิถุนายน", "07": "กรกฎาคม", "08": "สิงหาคม",
  "09": "กันยายน", "10": "ตุลาคม", "11": "พฤศจิกายน", "12": "ธันวาคม"
};

// ============================================================================
// 🚀 1. เริ่มต้นทำงานและตรวจสอบสิทธิ์
// ============================================================================
document.addEventListener("DOMContentLoaded", () => {
  if (!verifyPageAccess("ExpenseSummary")) return;

  document.getElementById("btnLogout").addEventListener("click", handleLogout);
  initMonthAndYearFilters();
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
      alert("❌ คุณไม่มีสิทธิ์เข้าใช้งานหน้าสรุปรายจ่าย");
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

function initMonthAndYearFilters() {
  const now = new Date();
  const currentMonth = String(now.getMonth() + 1).padStart(2, "0");
  const currentYearBE = now.getFullYear() + 543;

  const monthSelect = document.getElementById("filterExpenseMonth");
  if (monthSelect) monthSelect.value = currentMonth;

  const yearSelect = document.getElementById("filterExpenseYearBE");
  if (yearSelect) {
    let optionsHtml = "";
    for (let yBE = currentYearBE + 1; yBE >= currentYearBE - 3; yBE--) {
      const selected = yBE === currentYearBE ? "selected" : "";
      optionsHtml += `<option value="${yBE}" ${selected}>พ.ศ. ${yBE} (ค.ศ. ${yBE - 543})</option>`;
    }
    yearSelect.innerHTML = optionsHtml;
  }
}

// ============================================================================
// 🔍 2. ค้นหาข้อมูลทั้ง 2 ฝั่ง (expense และ cashout) พร้อมกัน
// ============================================================================
async function searchExpenseSummary() {
  if (isSearching) return;

  const monthVal = document.getElementById("filterExpenseMonth")?.value;
  const yearBEVal = parseInt(document.getElementById("filterExpenseYearBE")?.value, 10);

  if (!monthVal || isNaN(yearBEVal)) {
    return Swal.fire("แจ้งเตือน", "กรุณาเลือกเดือนและปี พ.ศ.", "warning");
  }

  const yearAD = yearBEVal - 543;
  const daysInMonth = new Date(yearAD, parseInt(monthVal, 10), 0).getDate();
  const startDate = `${yearAD}-${monthVal}-01`;
  const endDate = `${yearAD}-${monthVal}-${String(daysInMonth).padStart(2, "0")}`;
  currentFilterLabel = `เดือน ${THAI_MONTHS[monthVal]} พ.ศ. ${yearBEVal}`;

  const btn = document.getElementById("btnSearchExpenseSummary");
  const expTbody = document.getElementById("expenseSummaryTableBody");
  const cashTbody = document.getElementById("cashoutSummaryTableBody");
  const banner = document.getElementById("summaryPeriodBanner");
  const originalBtnHtml = btn ? btn.innerHTML : "";

  isSearching = true;
  if (btn) {
    btn.disabled = true;
    btn.innerHTML = `<span class="spinner-border spinner-border-sm me-1"></span>กำลังค้นหา...`;
  }

  const loadingRow = `
    <tr>
      <td colspan="4" class="text-center text-muted py-5">
        <div class="spinner-border text-primary spinner-border-sm me-2"></div>กำลังโหลดข้อมูล...
      </td>
    </tr>`;
  if (expTbody) expTbody.innerHTML = loadingRow;
  if (cashTbody) cashTbody.innerHTML = loadingRow;

  try {
    const [expenseRecords, cashoutRecords] = await Promise.all([
      fetchExpenseRecords(startDate, endDate),
      fetchCashoutRecords(yearAD, monthVal, daysInMonth)
    ]);

    buildGroupedData(expenseRecords, "paid", currentExpenseGroupedMap, currentExpenseUnpaidList);
    buildGroupedData(cashoutRecords, "done", currentCashoutGroupedMap, currentCashoutDebtList);

    if (banner) {
      banner.classList.remove("d-none");
      document.getElementById("summaryPeriodText").textContent = `ผลการค้นหา: ${currentFilterLabel}`;
    }

    renderSideTable({
      tbodyId: "expenseSummaryTableBody",
      badgeId: "expenseSideCountBadge",
      groupedMap: currentExpenseGroupedMap,
      debtList: currentExpenseUnpaidList,
      sideKey: "expense",
      debtLabel: "หนี้สิน (ยังไม่จ่าย / paid ≠ true)",
      accentClass: "text-primary"
    });

    renderSideTable({
      tbodyId: "cashoutSummaryTableBody",
      badgeId: "cashoutSideCountBadge",
      groupedMap: currentCashoutGroupedMap,
      debtList: currentCashoutDebtList,
      sideKey: "cashout",
      debtLabel: "หนี้สิน (ยังไม่ยืนยัน / status ≠ done)",
      accentClass: "text-danger"
    });
  } catch (err) {
    console.error("❌ searchExpenseSummary Error:", err);
    Swal.fire("ข้อผิดพลาด", "ไม่สามารถดึงข้อมูลได้: " + err.message, "error");
    const errRow = `<tr><td colspan="4" class="text-center text-danger py-4">เกิดข้อผิดพลาด: ${escapeHtml(err.message)}</td></tr>`;
    if (expTbody) expTbody.innerHTML = errRow;
    if (cashTbody) cashTbody.innerHTML = errRow;
  } finally {
    isSearching = false;
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = originalBtnHtml;
    }
  }
}

async function fetchExpenseRecords(startDate, endDate) {
  const q = query(
    collection(db, "expense"),
    where("doc_date", ">=", startDate),
    where("doc_date", "<=", endDate)
  );
  const snap = await getDocs(q);

  const records = [];
  snap.forEach(docSnap => {
    const f = docSnap.data() || {};
    const amount = getNum(f.net_amount !== undefined ? f.net_amount : f.total_amount);
    const category = (f.list || "").toString().trim() || "ไม่ระบุประเภท";
    const isSettled = String(f.paid || "").trim().toLowerCase() === "true";

    records.push({
      id: docSnap.id,
      date: f.doc_date || "-",
      docCode: f.doc_no || f.invoice_no || docSnap.id,
      shop: String(f.shop || "-").replace(/_/g, " "),
      title: f.supplier || "-",
      category,
      amount,
      isSettled,
      statusText: isSettled ? "จ่ายแล้ว" : "ยังไม่จ่าย",
      url: f.url || "",
      slip: f.slip || ""
    });
  });

  return records;
}

const UNCLASSIFIED_CATEGORY_LABEL = "ยังไม่ได้แยกประเภท category";

function normalizeCashoutCategory(rawCat) {
  const clean = (rawCat || "").toString().trim();
  if (
    !clean ||
    clean === "ไม่มี" ||
    clean === "ไม่ระบุประเภท" ||
    clean.startsWith("⚠️")
  ) {
    return UNCLASSIFIED_CATEGORY_LABEL;
  }
  return clean;
}

async function fetchCashoutRecords(yearAD, monthVal, daysInMonth) {
  const dateStrings = [];
  for (let d = 1; d <= daysInMonth; d++) {
    dateStrings.push(`${yearAD}-${monthVal}-${String(d).padStart(2, "0")}`);
  }

  const tasks = [];
  for (const store of CASH_OUT_STORES) {
    for (const dateStr of dateStrings) {
      tasks.push(
        (async () => {
          const billsRef = collection(db, "cashout", store, "days", dateStr, "bills");
          const snap = await getDocs(billsRef).catch(() => null);
          if (!snap || snap.empty) return [];

          const dayRows = [];
          snap.forEach(bDoc => {
            const f = bDoc.data() || {};
            const firstItem = Array.isArray(f.items) && f.items[0] ? f.items[0] : {};
            const itemsSum = Array.isArray(f.items)
              ? f.items.reduce((s, it) => s + getNum(it.total ?? it.amount), 0)
              : 0;

            const amount = getNum(f.bill_total ?? f.total_amount) || itemsSum;
            // อ่านเฉพาะฟิลด์ category ของบิลเท่านั้น ไม่ fallback ไปใช้ items[0].list
            const category = normalizeCashoutCategory(f.category);
            const isSettled = String(f.status || "").trim().toLowerCase() === "done";
            const shopName = String(f.shop_bill || f.shop_folder || store).replace(/_/g, " ");

            dayRows.push({
              id: bDoc.id,
              date: f.date_raw || f.date_bill || firstItem.date_bill || dateStr,
              docCode: bDoc.id.slice(0, 10),
              shop: shopName,
              title: f.supplier || firstItem.supplier || "บิลเงินสด",
              category,
              amount,
              isSettled,
              statusText: isSettled ? "done" : (f.status || "pending"),
              url: f.url || f.folder_url || "",
              slip: ""
            });
          });
          return dayRows;
        })()
      );
    }
  }

  const nested = await Promise.all(tasks);
  return nested.flat();
}

function buildGroupedData(records, _settledMode, groupedMap, debtList) {
  groupedMap.clear();
  debtList.length = 0;

  records.forEach(rec => {
    if (!groupedMap.has(rec.category)) {
      groupedMap.set(rec.category, {
        category: rec.category,
        totalAmount: 0,
        items: []
      });
    }
    const group = groupedMap.get(rec.category);
    group.totalAmount += rec.amount;
    group.items.push(rec);

    if (!rec.isSettled) {
      debtList.push(rec);
    }
  });
}

// ============================================================================
// 🎨 3. แสดงตารางแต่ละฝั่ง (วิธีเดียวกับฝั่งตั้งเบิก)
// ============================================================================
function renderSideTable({ tbodyId, badgeId, groupedMap, debtList, sideKey, debtLabel, accentClass }) {
  const tbody = document.getElementById(tbodyId);
  const badge = document.getElementById(badgeId);
  if (!tbody) return;

  const sortedGroups = Array.from(groupedMap.values()).sort((a, b) => {
    if (a.category === UNCLASSIFIED_CATEGORY_LABEL) return 1;
    if (b.category === UNCLASSIFIED_CATEGORY_LABEL) return -1;
    return b.totalAmount - a.totalAmount;
  });

  const totalBills = sortedGroups.reduce((sum, g) => sum + g.items.length, 0);
  const uncatGroup = groupedMap.get(UNCLASSIFIED_CATEGORY_LABEL);
  const unclassifiedCount = uncatGroup ? uncatGroup.items.length : 0;

  if (badge) {
    if (sideKey === "cashout" && unclassifiedCount > 0) {
      badge.innerHTML = `${totalBills} บิล · ยังไม่แยกประเภท ${unclassifiedCount}`;
    } else {
      badge.textContent = `${totalBills} บิล`;
    }
  }

  if (sortedGroups.length === 0) {
    tbody.innerHTML = `
      <tr>
        <td colspan="4" class="text-center text-muted py-5">
          <i class="bi bi-inbox fs-3 d-block mb-2"></i>
          ไม่พบรายการใน${escapeHtml(currentFilterLabel)}
        </td>
      </tr>`;
    return;
  }

  let grandTotal = 0;
  let html = "";

  sortedGroups.forEach((group, idx) => {
    grandTotal += group.totalAmount;
    const isUnclassified = group.category === UNCLASSIFIED_CATEGORY_LABEL;
    const rowClass = isUnclassified ? "table-warning" : "";
    const iconHtml = isUnclassified
      ? `<i class="bi bi-exclamation-triangle-fill text-warning me-1"></i>`
      : "";

    html += `
      <tr class="${rowClass}" onclick="openSideCategoryModal('${sideKey}', '${escapeAttr(group.category)}')" style="cursor: pointer;">
        <td class="text-center text-muted fw-bold">${idx + 1}</td>
        <td class="fw-semibold text-dark">${iconHtml}${escapeHtml(group.category)}</td>
        <td class="text-center"><span class="badge bg-light text-dark border">${group.items.length}</span></td>
        <td class="text-end fw-bold ${isUnclassified ? "text-dark" : accentClass}">${formatMoney(group.totalAmount)}</td>
      </tr>
    `;
  });

  html += `
    <tr class="table-light fw-bold border-top border-2">
      <td colspan="2" class="text-end">รวมทั้งหมด:</td>
      <td class="text-center">${totalBills}</td>
      <td class="text-end text-dark">${formatMoney(grandTotal)}</td>
    </tr>
  `;

  const debtTotal = debtList.reduce((sum, item) => sum + item.amount, 0);
  html += `
    <tr class="table-danger fw-bold border-top border-danger border-2" onclick="openSideDebtModal('${sideKey}')" style="cursor: pointer;">
      <td class="text-center text-danger"><i class="bi bi-exclamation-octagon-fill"></i></td>
      <td class="text-danger">${escapeHtml(debtLabel)}</td>
      <td class="text-center"><span class="badge bg-danger text-white">${debtList.length}</span></td>
      <td class="text-end text-danger">${formatMoney(debtTotal)}</td>
    </tr>
  `;

  tbody.innerHTML = html;
}

// ============================================================================
// 🪟 4. เปิด Modal รายการย่อยของฝั่งที่เลือก
// ============================================================================
function openSideCategoryModal(sideKey, categoryName) {
  const map = sideKey === "cashout" ? currentCashoutGroupedMap : currentExpenseGroupedMap;
  const sideTitle = sideKey === "cashout" ? "Cash Out" : "ตั้งเบิก";
  const group = map.get(categoryName);
  if (!group) return;

  renderSubItemsModal(`[${sideTitle}] ${group.category}`, group.totalAmount, group.items);
}

function openSideDebtModal(sideKey) {
  const list = sideKey === "cashout" ? currentCashoutDebtList : currentExpenseUnpaidList;
  const sideTitle = sideKey === "cashout" ? "Cash Out" : "ตั้งเบิก";
  const total = list.reduce((sum, item) => sum + item.amount, 0);

  renderSubItemsModal(`[${sideTitle}] หนี้สิน`, total, list);
}

function renderSubItemsModal(titleText, totalAmount, items) {
  document.getElementById("modalCategoryTitle").textContent = titleText;
  document.getElementById("modalPeriodSubTitle").textContent = currentFilterLabel;
  document.getElementById("modalCategoryTotal").textContent = formatMoney(totalAmount);

  const tbody = document.getElementById("modalSubItemsTableBody");
  if (!items || items.length === 0) {
    tbody.innerHTML = `<tr><td colspan="7" class="text-center py-4 text-muted">ไม่พบรายการย่อย</td></tr>`;
  } else {
    const sorted = [...items].sort((a, b) => String(a.date).localeCompare(String(b.date)));
    tbody.innerHTML = sorted.map(item => {
      const statusBadge = item.isSettled
        ? `<span class="badge bg-success">${escapeHtml(item.statusText)}</span>`
        : `<span class="badge bg-danger">${escapeHtml(item.statusText)}</span>`;

      let links = "";
      if (item.url) {
        links += `<a href="${escapeAttr(item.url)}" target="_blank" class="btn btn-xs btn-outline-primary py-0 px-2 me-1" title="ดูเอกสาร"><i class="bi bi-receipt"></i></a>`;
      }
      if (item.slip) {
        links += `<a href="${escapeAttr(item.slip)}" target="_blank" class="btn btn-xs btn-outline-success py-0 px-2" title="ดูสลิป"><i class="bi bi-cash-stack"></i></a>`;
      }
      if (!links) links = `<span class="text-muted small">-</span>`;

      return `
        <tr>
          <td class="text-nowrap">${escapeHtml(item.date)}</td>
          <td class="small fw-semibold">${escapeHtml(item.docCode)}</td>
          <td>${escapeHtml(item.shop)}</td>
          <td class="fw-bold text-dark">${escapeHtml(item.title)}</td>
          <td class="text-center">${statusBadge}</td>
          <td class="text-end fw-bold text-primary">${formatMoney(item.amount)}</td>
          <td class="text-center text-nowrap">${links}</td>
        </tr>
      `;
    }).join("");
  }

  bootstrap.Modal.getOrCreateInstance(document.getElementById("expenseSubItemsModal")).show();
}

// ============================================================================
// 🛠️ Helper Utilities
// ============================================================================
function getNum(val) {
  if (val === undefined || val === null || val === "") return 0;
  const parsed = Number(val);
  return isNaN(parsed) ? 0 : parsed;
}

function formatMoney(num) {
  return (Number(num) || 0).toLocaleString("th-TH", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  });
}

function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function escapeAttr(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

window.searchExpenseSummary = searchExpenseSummary;
window.openSideCategoryModal = openSideCategoryModal;
window.openSideDebtModal = openSideDebtModal;