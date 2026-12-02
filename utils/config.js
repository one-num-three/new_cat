// Pilot gateway. Local two-identity tests use the isolated server test harness.
module.exports = {
  mode: 'local', // local | cloud
  baseUrl: 'https://seu-link.fit/catmouse',
  wsUrl: 'wss://seu-link.fit/catmouse',
  // Immutable, public artwork only; no tokens or player information in URLs.
  settlementAssetBase: 'https://seu-link.fit/catmouse/static/settlement/v1',
  cloudEnv: '',
  cloudService: '',
  localTestIdentities: false // production uses wx.login; server test identities stay disabled
};
