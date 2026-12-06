// public/back-office/js/expense-summary.js
import { db, insertAuditLog } from "../../js/firestore.js";
import { 
  collection, 
  getDocs,
  query,
  where
} from "https://www.gstatic.com/firebasejs/10.8.0/firebase-firestore.js";

window.currentUser = null;
let isSearching = false;
let currentGroupedMap = new Map(); // เก็บรายการย่อยแยกตาม list
let currentUnpaidList = [];        // เก็บรายการหนี้สิน (paid !== "true")
let currentFilterLabel = "";

const THAI_MONTHS = {
  "01": "มกราคม",
  "02": "กุมภาพันธ์",
  "03": "มีนาคม",
  "04": "เมษายน",
  "05": "พฤษภาคม",
  "06": "มิถุนายน",
  "07": "กรกฎาคม",
  "08": "สิงหาคม",
  "09": "กันยายน",
  "10": "ตุลาคม",
  "11": "พฤศจิกายน",
  "12": "ธันวาคม"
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
  const currentYearAD = now.getFullYear();
  const currentYearBE = currentYearAD + 543;

  const monthSelect = document.getElementById("filterExpenseMonth");
  if (monthSelect) {
    monthSelect.value = currentMonth;
  }

  const yearSelect = document.getElementById("filterExpenseYearBE");
  if (yearSelect) {
    let optionsHtml = "";
    // สร้างตัวเลือก พ.ศ. ย้อนหลัง 3 ปี ถึงล่วงหน้า 1 ปี
    for (let yBE = currentYearBE + 1; yBE >= currentYearBE - 3; yBE--) {
      const selected = yBE === currentYearBE ? "selected" : "";
      optionsHtml += `<option value="${yBE}" ${selected}>พ.ศ. ${yBE} (ค.ศ. ${yBE - 543})</option>`;
    }
    yearSelect.innerHTML = optionsHtml;
  }
}

// ============================================================================
// 🔍 2. ค้นหาและจัดกลุ่มข้อมูลจากคอลเลกชัน expense ตามเดือนและ พ.ศ.
// ============================================================================
async function searchExpenseSummary() {
  if (isSearching) return;

  const monthVal = document.getElementById("filterExpenseMonth")?.value;
  const yearBEVal = parseInt(document.getElementById("filterExpenseYearBE")?.value, 10);

  if (!monthVal || isNaN(yearBEVal)) {
    return Swal.fire("แจ้งเตือน", "กรุณาเลือกเดือนและปี พ.ศ.", "warning");
  }

  // แปลง พ.ศ. เป็น ค.ศ. และสร้างช่วงวันที่ YYYY-MM-01 ถึง YYYY-MM-31
  const yearAD = yearBEVal - 543;
  const startDate = `${yearAD}-${monthVal}-01`;
  const endDate = `${yearAD}-${monthVal}-31`;
  currentFilterLabel = `เดือน ${THAI_MONTHS[monthVal]} พ.ศ. ${yearBEVal}`;

  const btn = document.getElementById("btnSearchExpenseSummary");
  const tbody = document.getElementById("expenseSummaryTableBody");
  const banner = document.getElementById("summaryPeriodBanner");
  const originalBtnHtml = btn ? btn.innerHTML : "";

  isSearching = true;
  if (btn) {
    btn.disabled = true;
    btn.innerHTML = `<span class="spinner-border spinner-border-sm me-1"></span>กำลังค้นหา...`;
  }
  if (tbody) {
    tbody.innerHTML = `
      <tr>
        <td colspan="4" class="text-center text-muted py-5">
          <div class="spinner-border text-primary spinner-border-sm me-2"></div>กำลังดึงข้อมูลรายจ่าย ${escapeHtml(currentFilterLabel)}...
        </td>
      </tr>`;
  }

  try {
    const q = query(
      collection(db, "expense"),
      where("doc_date", ">=", startDate),
      where("doc_date", "<=", endDate)
    );
    const snap = await getDocs(q);

    currentGroupedMap = new Map();
    currentUnpaidList = [];

    snap.forEach(docSnap => {
      const f = docSnap.data() || {};
      const netAmount = getNum(f.net_amount !== undefined ? f.net_amount : f.total_amount);
      const categoryName = (f.list || "").toString().trim() || "ไม่ระบุประเภท";
      const isPaid = String(f.paid || "").trim().toLowerCase() === "true";

      const recordItem = {
        id: docSnap.id,
        doc_date: f.doc_date || "-",
        doc_no: f.doc_no || "-",
        invoice_no: f.invoice_no || "-",
        shop: f.shop || "-",
        supplier: f.supplier || "-",
        list: categoryName,
        net_amount: netAmount,
        paid: isPaid,
        pay_ch: f.pay_ch || "-",
        pay_day: f.pay_day || "-",
        url: f.url || "",
        slip: f.slip || ""
      };

      // 1. จัดกลุ่มตามประเภทค่าใช้จ่าย (list)
      if (!currentGroupedMap.has(categoryName)) {
        currentGroupedMap.set(categoryName, {
          category: categoryName,
          totalNetAmount: 0,
          items: []
        });
      }
      const group = currentGroupedMap.get(categoryName);
      group.totalNetAmount += netAmount;
      group.items.push(recordItem);

      // 2. แยกรายการหนี้สิน (paid ไม่ใช่ "true")
      if (!isPaid) {
        currentUnpaidList.push(recordItem);
      }
    });

    if (banner) {
      banner.classList.remove("d-none");
      document.getElementById("summaryPeriodText").textContent = `ผลการค้นหา: ${currentFilterLabel}`;
    }

    renderSummaryTable();
  } catch (err) {
    console.error("❌ searchExpenseSummary Error:", err);
    Swal.fire("ข้อผิดพลาด", "ไม่สามารถดึงข้อมูลได้: " + err.message, "error");
    if (tbody) {
      tbody.innerHTML = `<tr><td colspan="4" class="text-center text-danger py-4">เกิดข้อผิดพลาด: ${escapeHtml(err.message)}</td></tr>`;
    }
  } finally {
    isSearching = false;
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = originalBtnHtml;
    }
  }
}

// ============================================================================
// 🎨 3. แสดงตารางสรุปประเภทค่าใช้จ่าย และบรรทัดท้าย "หนี้สิน"
// ============================================================================
function renderSummaryTable() {
  const tbody = document.getElementById("expenseSummaryTableBody");
  if (!tbody) return;

  if (currentGroupedMap.size === 0) {
    tbody.innerHTML = `
      <tr>
        <td colspan="4" class="text-center text-muted py-5">
          <i class="bi bi-inbox fs-2 d-block mb-2"></i>
          ไม่พบรายการจ่ายใน${escapeHtml(currentFilterLabel)}
        </td>
      </tr>`;
    return;
  }

  // เรียงลำดับประเภทค่าใช้จ่ายตามยอดเงินจากมากไปน้อย
  const sortedGroups = Array.from(currentGroupedMap.values()).sort(
    (a, b) => b.totalNetAmount - a.totalNetAmount
  );

  let grandTotalAll = 0;
  let grandBillCount = 0;
  let html = "";

  sortedGroups.forEach((group, idx) => {
    grandTotalAll += group.totalNetAmount;
    grandBillCount += group.items.length;

    html += `
      <tr onclick="openCategoryDetailModal('${escapeAttr(group.category)}')" style="cursor: pointer;">
        <td class="text-center text-muted fw-bold">${idx + 1}</td>
        <td>
          <span class="fw-bold text-dark">
            <i class="bi bi-tag-fill text-primary me-2"></i>${escapeHtml(group.category)}
          </span>
        </td>
        <td class="text-center">
          <span class="badge bg-secondary-subtle text-dark border px-3">${group.items.length} บิล</span>
        </td>
        <td class="text-end fw-bold text-primary fs-6">
          ${formatMoney(group.totalNetAmount)}
        </td>
      </tr>
    `;
  });

  // แถวรวมยอดรายจ่ายทั้งหมด
  html += `
    <tr class="table-light fw-bold border-top border-2">
      <td colspan="2" class="text-end text-dark">รวมรายจ่ายทั้งหมด (${escapeHtml(currentFilterLabel)}):</td>
      <td class="text-center text-dark">${grandBillCount} บิล</td>
      <td class="text-end text-dark fs-5">${formatMoney(grandTotalAll)}</td>
    </tr>
  `;

  // บรรทัดท้าย: หนี้สิน (รายการที่ paid ไม่ใช่ "true")
  const totalUnpaidAmount = currentUnpaidList.reduce((sum, item) => sum + item.net_amount, 0);

  html += `
    <tr class="table-danger fw-bold border-top border-danger border-2" onclick="openUnpaidDetailModal()" style="cursor: pointer;">
      <td class="text-center text-danger"><i class="bi bi-exclamation-octagon-fill"></i></td>
      <td class="text-danger">
        หนี้สิน (รายการที่ยังไม่ชำระเงิน / paid ≠ true)
      </td>
      <td class="text-center">
        <span class="badge bg-danger text-white px-3">${currentUnpaidList.length} บิล</span>
      </td>
      <td class="text-end text-danger fs-5">
        ${formatMoney(totalUnpaidAmount)}
      </td>
    </tr>
  `;

  tbody.innerHTML = html;
}

// ============================================================================
// 🪟 4. เปิด Modal แสดงรายการย่อย (เมื่อกดที่ประเภทค่าใช้จ่าย หรือ กดที่หนี้สิน)
// ============================================================================
function openCategoryDetailModal(categoryName) {
  const group = currentGroupedMap.get(categoryName);
  if (!group) return;

  renderSubItemsModal(
    `ประเภทค่าใช้จ่าย: ${group.category}`,
    group.totalNetAmount,
    group.items
  );
}

function openUnpaidDetailModal() {
  const totalUnpaid = currentUnpaidList.reduce((sum, item) => sum + item.net_amount, 0);
  renderSubItemsModal(
    "หนี้สิน (รายการที่ยังไม่ชำระเงิน)",
    totalUnpaid,
    currentUnpaidList
  );
}

function renderSubItemsModal(titleText, totalAmount, items) {
  document.getElementById("modalCategoryTitle").textContent = titleText;
  document.getElementById("modalPeriodSubTitle").textContent = currentFilterLabel;
  document.getElementById("modalCategoryTotal").textContent = formatMoney(totalAmount);

  const tbody = document.getElementById("modalSubItemsTableBody");
  if (!items || items.length === 0) {
    tbody.innerHTML = `<tr><td colspan="8" class="text-center py-4 text-muted">ไม่พบรายการย่อย</td></tr>`;
  } else {
    // เรียงรายการย่อยตามวันที่เอกสาร
    const sortedItems = [...items].sort((a, b) => a.doc_date.localeCompare(b.doc_date));

    tbody.innerHTML = sortedItems.map(item => {
      const statusBadge = item.paid
        ? `<span class="badge bg-success"><i class="bi bi-check-circle"></i> จ่ายแล้ว</span>`
        : `<span class="badge bg-danger"><i class="bi bi-clock"></i> ยังไม่จ่าย</span>`;

      let docLinksHtml = "";
      if (item.url) {
        docLinksHtml += `<a href="${escapeAttr(item.url)}" target="_blank" class="btn btn-xs btn-outline-primary py-0 px-2 me-1" title="ดูบิล"><i class="bi bi-receipt"></i></a>`;
      }
      if (item.slip) {
        docLinksHtml += `<a href="${escapeAttr(item.slip)}" target="_blank" class="btn btn-xs btn-outline-success py-0 px-2" title="ดูสลิปโอน"><i class="bi bi-cash-stack"></i></a>`;
      }
      if (!docLinksHtml) docLinksHtml = `<span class="text-muted small">-</span>`;

      return `
        <tr>
          <td class="text-nowrap">${escapeHtml(item.doc_date)}</td>
          <td class="small fw-semibold">${escapeHtml(item.doc_no)}</td>
          <td>${escapeHtml(String(item.shop).replace(/_/g, ' '))}</td>
          <td class="fw-bold text-dark">${escapeHtml(item.supplier)}</td>
          <td class="small text-muted">${escapeHtml(item.invoice_no)}</td>
          <td class="text-center">${statusBadge}</td>
          <td class="text-end fw-bold text-primary">${formatMoney(item.net_amount)}</td>
          <td class="text-center text-nowrap">${docLinksHtml}</td>
        </tr>
      `;
    }).join("");
  }

  const modalEl = document.getElementById("expenseSubItemsModal");
  bootstrap.Modal.getOrCreateInstance(modalEl).show();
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

// ผูกฟังก์ชันเข้า window
window.searchExpenseSummary = searchExpenseSummary;
window.openCategoryDetailModal = openCategoryDetailModal;
window.openUnpaidDetailModal = openUnpaidDetailModal;