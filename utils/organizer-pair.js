function showCode(api, result, current, page) {
  const path = result.role === 'referee' ? '/organizer/desk.html' : '/organizer/';
  const address = api.config.mode === 'local' ? api.config.baseUrl.replace(/\/$/, '') + path : '活动服务的 ' + path + ' 页面';
  const content = result.code.match(/.{4}/g).join(' ') + '\n在电脑打开 ' + address + ' 输入此码。两分钟内可使用一次。';
  const onConfirm = () => { if (current()) wx.setClipboardData({ data: result.code }); };
  if (page && typeof page.openPairModal === 'function') {
    page.openPairModal({ title: '工作台配对码', content, confirmText: '复制', cancelText: '关闭', onConfirm });
    return;
  }
  wx.showModal({
    title: '工作台配对码',
    content,
    confirmText: '复制',
    cancelText: '关闭',
    success: r => { if (r.confirm) onConfirm(); }
  });
}

// Open the pairing dialog on the current page so live location keeps its lifecycle.
async function pair(page, api) {
  if (!page.active || page.devPreview || !page.data.organizerRole || page.pairPending) return;
  const id = page.data.roomId, epoch = page.lifecycle, viewer = wx.getStorageSync('v2UserId');
  const current = () => page.active && page.lifecycle === epoch && page.data.roomId === id && page.data.organizerRole && wx.getStorageSync('v2UserId') === viewer;
  page.pairPending = true;
  try {
    const result = await api.organizerPair(id);
    if (!current()) return;
    showCode(api, result, current, page);
  } catch (e) { if (current()) wx.showToast({title:e.message || '未取得配对码',icon:'none'}); }
  finally { page.pairPending = false; }
}
module.exports = { pair, showCode };
