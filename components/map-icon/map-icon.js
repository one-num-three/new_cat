const icons = new Set([
  'bag', 'bell', 'bellOff', 'boot', 'check', 'chevronDown', 'chevronLeft', 'chevronRight',
  'chevronUp', 'cloak', 'clock', 'close', 'code', 'compass', 'copy', 'crown',
  'cube', 'dice', 'door', 'download', 'dusk', 'edit', 'eye', 'flag',
  'image', 'info', 'layers', 'locate', 'map', 'minus', 'moon', 'more',
  'paste', 'pause', 'pin', 'plus', 'route', 'rules', 'scan', 'settings',
  'share', 'signal0', 'signal1', 'signal2', 'signal3', 'signal4', 'sun', 'target',
  'team', 'trash', 'undo', 'user', 'warning',
]);

Component({
  properties: {
    kind: { type: String, value: 'code' },
    size: { type: Number, value: 30 },
    tone: { type: String, value: 'ink' }
  },
  data: { asset: '/assets/ui-icons/code.svg' },
  observers: {
    kind(value) {
      const name = icons.has(value) ? value : 'code';
      this.setData({ asset: '/assets/ui-icons/' + name + '.svg' });
    }
  }
});
