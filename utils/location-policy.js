const MAX_ACCURACY_M = 150;

function usableAccuracy(metres) {
  return Number.isFinite(metres) && metres >= 0 && metres <= MAX_ACCURACY_M;
}

module.exports = { MAX_ACCURACY_M, usableAccuracy };
