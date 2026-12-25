document.addEventListener('DOMContentLoaded', async () => {
  const urlInput = document.getElementById('attendwiseUrl');
  const statusEl = document.getElementById('statusMsg');
  const btn = document.getElementById('btnSyncNow');

  const stored = await chrome.storage.local.get(['attendwiseUrl']);
  if (stored.attendwiseUrl) {
    urlInput.value = stored.attendwiseUrl;
  } else {
    urlInput.value = 'http://localhost:5500/index.html';
  }

  btn.addEventListener('click', async () => {
    const targetUrl = urlInput.value.trim();
    if (!targetUrl) return;
    await chrome.storage.local.set({ attendwiseUrl: targetUrl });

    statusEl.className = 'status';
    statusEl.textContent = 'Reading PWIOI attendance...';

    try {
      const tabs = await chrome.tabs.query({ url: 'https://app.pwioi.club/*' });
      const pwioiTab = tabs[0];
      if (!pwioiTab) {
        statusEl.className = 'status err';
        statusEl.textContent = 'Open app.pwioi.club/dashboard/student/attendance first.';
        return;
      }

      const [{ result: rawText }] = await chrome.scripting.executeScript({
        target: { tabId: pwioiTab.id },
        func: () => document.body.innerText || '',
      });

      const encoded = btoa(unescape(encodeURIComponent(rawText)));

      // Check if AttendWise is already open in any tab (localhost or file://)
      const allTabs = await chrome.tabs.query({});
      const existingTab = allTabs.find(
        (t) => t.url && (t.url.includes('localhost:5500') || t.url.includes('/attendance/index.html'))
      );

      if (existingTab) {
        const base = existingTab.url.split('#')[0];
        await chrome.tabs.update(existingTab.id, { url: `${base}#pwioi_text=${encoded}`, active: true });
        statusEl.textContent = 'Synced into your open AttendWise tab!';
      } else {
        const syncUrl = `${targetUrl.split('#')[0]}#pwioi_text=${encoded}`;
        await chrome.tabs.create({ url: syncUrl });
        statusEl.textContent = 'Synced! Opening AttendWise...';
      }
    } catch (err) {
      statusEl.className = 'status err';
      statusEl.textContent = `Error: ${err.message}`;
    }
  });
});
