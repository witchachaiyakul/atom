// public/js/fin-report.js
import { db, insertAuditLog } from "../../js/firestore.js";
import { 
  collection, 
  getDocs 
} from "https://www.gstatic.com/firebasejs/10.8.0/firebase-firestore.js";

window.currentUser = null;
let isFetchingFinancial = false;

const STORE_MAP = {
  "Atom": "Atom",
  "Atom Beach": "Atom_Beach",
  "Good Time": "Good_Time",
  "Paradise": "Paradise",
  "Tiger King Bar & Bistro": "Tiger_King_Bar_&_Bistro"
};

// ============================================================================
// 🚀 1. เริ่มต้นทำงานและตรวจสอบสิทธิ์
// ============================================================================
document.addEventListener("DOMContentLoaded", async () => {
  if (!verifyPageAccess("FinancialReportSection")) return;

  document.getElementById("btnLogout").addEventListener("click", handleLogout);

  // ตั้งค่าช่วงวันที่เริ่มต้น: วันที่ 1 ของเดือนปัจจุบัน ถึง วันที่ปัจจุบัน
  const now = new Date();
  const localToday = new Date(now.getTime() - now.getTimezoneOffset() * 60000)
    .toISOString()
    .split("T")[0];
  const firstDayOfMonth = localToday.slice(0, 8) + "01";

  const startEl = document.getElementById("finStartDate");
  const endEl = document.getElementById("finEndDate");
  if (startEl && !startEl.value) startEl.value = firstDayOfMonth;
  if (endEl && !endEl.value) endEl.value = localToday;

  await fetchFinancialData();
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
      alert("❌ คุณไม่มีสิทธิ์เข้าใช้งานหน้ารายงานสรุปผลประกอบการ");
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
// 📊 2. ดึงข้อมูลรายรับ (Income), Cash Out และรายจ่ายตั้งเบิก (Expense) พร้อมกัน
// ============================================================================
async function fetchFinancialData() {
  if (isFetchingFinancial) return;

  const start = document.getElementById('finStartDate').value;
  const end = document.getElementById('finEndDate').value;
  const store = document.getElementById('finStoreSelect').value;

  if (!start || !end) {
    return Swal.fire("แจ้งเตือน", "กรุณาระบุช่วงวันที่", "warning");
  }
  if (start > end) {
    return Swal.fire("แจ้งเตือน", "วันที่เริ่มต้นต้องไม่มากกว่าวันที่สิ้นสุด", "warning");
  }

  const btn = document.getElementById("btnProcessFin");
  const tbody = document.getElementById("finSummaryTableBody");
  const originalBtnHtml = btn ? btn.innerHTML : "";

  isFetchingFinancial = true;
  if (btn) {
    btn.disabled = true;
    btn.innerHTML = `<span class="spinner-border spinner-border-sm me-1"></span>กำลังประมวลผล...`;
  }
  if (tbody) {
    tbody.innerHTML = `
      <tr>
        <td colspan="6" class="text-center text-muted py-5">
          <div class="spinner-border text-success spinner-border-sm me-2"></div>กำลังประมวลผลรายรับ-รายจ่าย...
        </td>
      </tr>`;
  }

  try {
    // ดึงข้อมูลทั้ง 2 คอลเลกชันพร้อมกัน
    const [incomeAndCashoutRows, reimburseRows] = await Promise.all([
      getIncomeAndCashoutReport(start, end, store),
      getReimburseExpenseReport(start, end, store)
    ]);

    renderFinancialOverview(incomeAndCashoutRows, reimburseRows);
  } catch (err) {
    console.error("❌ Financial Data Error:", err);
    Swal.fire("ข้อผิดพลาด", "ไม่สามารถดึงข้อมูลได้: " + err.message, "error");
    if (tbody) {
      tbody.innerHTML = `<tr><td colspan="6" class="text-center text-danger py-4">เกิดข้อผิดพลาด: ${escapeHtml(err.message)}</td></tr>`;
    }
  } finally {
    isFetchingFinancial = false;
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = originalBtnHtml;
    }
  }
}

// 2.1 ดึงรายได้รวม และ ยอดจ่าย cash_out จาก income/{storeId}/daily_records
async function getIncomeAndCashoutReport(start, end, store) {
  let targetStores = [];
  if (store === "ทั้งหมด") {
    targetStores = Object.values(STORE_MAP);
  } else {
    const mappedStore = STORE_MAP[store.trim()];
    targetStores = mappedStore ? [mappedStore] : [store.trim().replace(/\s+/g, '_')];
  }

  const storePromises = targetStores.map(async (storeId) => {
    const colRef = collection(db, "income", storeId, "daily_records");
    const snap = await getDocs(colRef);
    return snap.docs.map(docSnap => ({
      storeId,
      docId: docSnap.id,
      fields: docSnap.data() || {}
    }));
  });

  const nestedDocs = await Promise.all(storePromises);
  const allDocuments = nestedDocs.flat();

  return allDocuments
    .map(entry => {
      const docId = entry.docId; // รูปแบบ YYYY-MM-DD
      const shopDisplay = normalizeShopDisplay(entry.storeId);
      const f = entry.fields;

      // ยอดรายได้รวม
      let totalCollected = 0;
      if (Array.isArray(f.records) && f.records.length > 0 && f.records[0]) {
        const rf = f.records[0];
        totalCollected = getNum(rf["Total Amount Collected"] ?? rf.TotalAmountCollected);
      } else {
        totalCollected = getNum(f.total_amount);
      }

      // ยอดจ่าย Cash Out จากฟิลด์ cash_out
      const cashOutVal = getNum(f.cash_out);

      return {
        date: docId,
        store: shopDisplay,
        inc: totalCollected,
        cashOut: cashOutVal
      };
    })
    .filter(item => item.date >= start && item.date <= end);
}

// 2.2 ดึงรายจ่ายตั้งเบิก จากคอลเลกชัน expense/{docId}
async function getReimburseExpenseReport(start, end, store) {
  const colRef = collection(db, "expense");
  const snap = await getDocs(colRef);

  const selectedShopNorm = store === "ทั้งหมด" ? "" : normalizeShopDisplay(store).toLowerCase();

  const rows = [];
  snap.forEach(docSnap => {
    const f = docSnap.data() || {};
    const docDate = (f.doc_date || "").toString().trim();
    if (!docDate || docDate < start || docDate > end) return;

    const shopDisplay = normalizeShopDisplay(f.shop || "ไม่ระบุร้าน");
    if (selectedShopNorm && shopDisplay.toLowerCase() !== selectedShopNorm) return;

    // ใช้ net_amount เป็นหลัก หากไม่มีให้ใช้ total_amount
    const amount = getNum(f.net_amount !== undefined ? f.net_amount : f.total_amount);

    rows.push({
      date: docDate,
      store: shopDisplay,
      reimburse: amount
    });
  });

  return rows;
}

// ============================================================================
// 🎨 3. แสดงผลการ์ดสรุป 4 ช่อง และตารางเปรียบเทียบ (renderFinancialOverview)
// ============================================================================
function renderFinancialOverview(incomeRows, reimburseRows) {
  const displayInc = document.getElementById('finTotalIncomeDisplay');
  const displayCashOut = document.getElementById('finTotalCashOutDisplay');
  const displayCashOutPct = document.getElementById('finCashOutPercentDisplay');
  const displayReimburse = document.getElementById('finTotalReimburseDisplay');
  const displayReimbursePct = document.getElementById('finReimbursePercentDisplay');
  const displayProfit = document.getElementById('finNetProfitDisplay');
  const displayProfitPct = document.getElementById('finProfitPercentDisplay');
  const tbody = document.getElementById('finSummaryTableBody');

  const combinedMap = new Map(); // key: "YYYY-MM-DD_storelowercase" -> { date, store, inc, cashOut, reimburse }

  // รวมฝั่ง Income + Cash Out
  (incomeRows || []).forEach(item => {
    const key = `${item.date}_${item.store.toLowerCase()}`;
    if (!combinedMap.has(key)) {
      combinedMap.set(key, {
        date: item.date,
        store: item.store,
        inc: 0,
        cashOut: 0,
        reimburse: 0
      });
    }
    const entry = combinedMap.get(key);
    entry.inc += item.inc;
    entry.cashOut += item.cashOut;
  });

  // รวมฝั่งรายจ่ายตั้งเบิก (Expense)
  (reimburseRows || []).forEach(item => {
    const key = `${item.date}_${item.store.toLowerCase()}`;
    if (!combinedMap.has(key)) {
      combinedMap.set(key, {
        date: item.date,
        store: item.store,
        inc: 0,
        cashOut: 0,
        reimburse: 0
      });
    }
    combinedMap.get(key).reimburse += item.reimburse;
  });

  // เรียงตามวันที่และชื่อร้าน
  const sortedRows = Array.from(combinedMap.values()).sort((a, b) => {
    const dateCmp = a.date.localeCompare(b.date);
    return dateCmp !== 0 ? dateCmp : a.store.localeCompare(b.store);
  });

  let totalInc = 0;
  let totalCashOut = 0;
  let totalReimburse = 0;
  let rowsHtml = "";

  if (sortedRows.length > 0) {
    sortedRows.forEach(row => {
      totalInc += row.inc;
      totalCashOut += row.cashOut;
      totalReimburse += row.reimburse;

      const rowProfit = row.inc - row.cashOut - row.reimburse;
      const profitColor = rowProfit >= 0 ? "text-success" : "text-danger";

      rowsHtml += `
        <tr>
          <td>${escapeHtml(row.date)}</td>
          <td>${escapeHtml(row.store)}</td>
          <td class="text-end text-primary fw-bold">${formatMoney(row.inc)}</td>
          <td class="text-end text-danger">${formatMoney(row.cashOut)}</td>
          <td class="text-end text-warning-emphasis fw-semibold">${formatMoney(row.reimburse)}</td>
          <td class="text-end fw-bold ${profitColor}">${formatMoney(rowProfit)}</td>
        </tr>
      `;
    });
  } else {
    rowsHtml = '<tr><td colspan="6" class="text-center py-5 text-muted">ไม่พบข้อมูลในช่วงเวลาดังกล่าว</td></tr>';
  }

  // คำนวณกำไรเบื้องต้นสุทธิ (รายได้รวม - รายจ่าย Cash Out - รายจ่ายตั้งเบิก)
  const netProfit = totalInc - totalCashOut - totalReimburse;

  // อัปเดตการ์ดทั้ง 4 ช่อง
  if (displayInc) displayInc.innerText = formatMoney(totalInc);
  if (displayCashOut) displayCashOut.innerText = formatMoney(totalCashOut);
  if (displayReimburse) displayReimburse.innerText = formatMoney(totalReimburse);
  if (displayProfit) displayProfit.innerText = formatMoney(netProfit);

  // อัปเดตเปอร์เซ็นต์เทียบกับรายได้รวม
  if (totalInc > 0) {
    const cashOutPct = (totalCashOut / totalInc) * 100;
    const reimbursePct = (totalReimburse / totalInc) * 100;
    const profitPct = (netProfit / totalInc) * 100;

    if (displayCashOutPct) displayCashOutPct.innerHTML = `คิดเป็น <strong>${cashOutPct.toFixed(2)}%</strong> ของรายได้`;
    if (displayReimbursePct) displayReimbursePct.innerHTML = `คิดเป็น <strong>${reimbursePct.toFixed(2)}%</strong> ของรายได้`;
    if (displayProfitPct) displayProfitPct.innerHTML = `กำไรสุทธิ <strong>${profitPct.toFixed(2)}%</strong> ของรายได้`;
  } else {
    if (displayCashOutPct) displayCashOutPct.innerText = "0%";
    if (displayReimbursePct) displayReimbursePct.innerText = "0%";
    if (displayProfitPct) displayProfitPct.innerText = "0%";
  }

  if (tbody) tbody.innerHTML = rowsHtml;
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
  return (Number(num) || 0).toLocaleString(undefined, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  });
}

function normalizeShopDisplay(rawShop) {
  const clean = String(rawShop || "").replace(/_/g, ' ').trim();
  const key = clean.toLowerCase();
  if (key === "atom") return "Atom";
  if (key === "atom beach") return "Atom Beach";
  if (key === "good time") return "Good Time";
  if (key === "paradise") return "Paradise";
  if (key === "tiger king bar & bistro" || key === "tiger king") return "Tiger King Bar & Bistro";
  return clean;
}

function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

// ผูกฟังก์ชันเข้า window
window.fetchFinancialData = fetchFinancialData;