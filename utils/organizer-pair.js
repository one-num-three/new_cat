function showCode(api, result, current, page) {
  const path = result.role === 'referee' ? '/organizer/desk.html' : '/organizer/';
  const base = String(api.config.baseUrl || '').replace(/\/$/, '');
  const fullUrl = base && /^https?:\/\//i.test(base) ? base + path : '';
  const address = fullUrl || ('活动服务的 ' + path + ' 页面');
  const content = '配对码：' + result.code.match(/.{4}/g).join(' ') + (fullUrl ? '\n访问地址：' + fullUrl : '\n打开 ' + address) + '\n两分钟内可使用一次。';
  const onConfirm = () => { if (current()) wx.setClipboardData({ data: fullUrl ? result.code + '\n' + fullUrl : result.code }); };
  if (page && typeof page.openPairModal === 'function') {
    page.openPairModal({ title: '工作台配对码', content, confirmText: fullUrl ? '复制码和地址' : '复制', cancelText: '关闭', onConfirm });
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
