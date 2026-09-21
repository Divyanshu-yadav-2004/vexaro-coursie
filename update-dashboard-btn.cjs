const fs = require('fs');

let html = fs.readFileSync('admin-dashboard.html', 'utf8');

// 1. Add manual refresh button in navbar
const targetNav = '<button class="theme-toggle" id="theme-toggle-btn" aria-label="Toggle Dark Mode">🌓</button>';
const refreshBtn = '<button class="btn btn-outline btn-sm" id="btn-admin-refresh" onclick="triggerManualRefresh(this)" title="Sync latest data from PostgreSQL" style="margin-right:6px;">🔄 Refresh Data</button>\n      ' + targetNav;

if (html.includes(targetNav) && !html.includes('id="btn-admin-refresh"')) {
  html = html.replace(targetNav, refreshBtn);
  console.log('Added refresh button to navbar.');
}

// 2. Add triggerManualRefresh function implementation
const targetFunc = 'function loadDashboardData() {';
const helperFunc = `async function triggerManualRefresh(btn) {
      if (btn) {
        btn.disabled = true;
        btn.textContent = '⏳ Refreshing...';
      }
      try {
        await refreshAdminDataFromDatabase({ silent: false, forceFull: true });
        showToast('✅ Synchronized latest data from database', 'success');
      } catch (err) {
        showToast('⚠️ Sync error: ' + err.message, 'warning');
      } finally {
        if (btn) {
          btn.disabled = false;
          btn.textContent = '🔄 Refresh Data';
        }
      }
    }

    `;

if (html.includes(targetFunc) && !html.includes('function triggerManualRefresh')) {
  html = html.replace(targetFunc, helperFunc + targetFunc);
  console.log('Added triggerManualRefresh helper function.');
}

fs.writeFileSync('admin-dashboard.html', html, 'utf8');
console.log('admin-dashboard.html successfully updated.');
