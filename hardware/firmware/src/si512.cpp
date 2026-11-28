#include "si512.h"

#ifdef CATMOUSE_NFC_SI512

#include <algorithm>
#include <Arduino.h>
#include <Wire.h>
#include <esp_system.h>
#include <string.h>

#include "bus.h"
#include "config.h"

namespace {
// Si512 data sheet, sections 7, 8.4 and 17.3.
constexpr uint8_t Address = 0x28;  // EA and ADR[2:0] are grounded.
enum Register : uint8_t {
  Command = 0x01, ComEn = 0x02, DivEn = 0x03, ComIrq = 0x04, DivIrq = 0x05,
  Error = 0x06, Status2 = 0x08, FifoData = 0x09, FifoLevel = 0x0A,
  Control = 0x0C, BitFraming = 0x0D, Mode = 0x11, TxMode = 0x12,
  RxMode = 0x13, TxControl = 0x14, TxAuto = 0x15, MifNfc = 0x1C, Version = 0x37,
};
constexpr uint8_t Idle = 0x00;
constexpr uint8_t ConfigureTarget = 0x01;
constexpr uint8_t Transceive = 0x0C;
constexpr uint8_t AutoColl = 0x0D;
constexpr uint8_t RxIrq = 0x20;
constexpr uint8_t ErrorIrq = 0x02;
constexpr uint8_t TargetActivated = 0x10;
constexpr uint8_t RfDrivers = 0x03;
constexpr uint8_t Initiator = 0x10;
constexpr uint8_t StartSend = 0x80;
constexpr uint8_t CrcEnabled = 0x80;
constexpr uint8_t ReaderMode = 0x3D;
constexpr uint8_t TargetMode = 0x39;  // Let AutoColl detect the external NFC-A field.
constexpr uint8_t FrameCapacity = 62;
constexpr uint8_t FrameSizeCode = 5;  // 64 bytes including PCB and CRC.
constexpr uint8_t More = 0x10;
constexpr uint8_t Sequence = 0x01;
constexpr uint8_t IBlock = 0x02;
constexpr uint8_t RAck = 0xA2;
constexpr uint8_t RNak = 0xB2;
constexpr uint8_t Deselect = 0xC2;
constexpr uint8_t Wtx = 0xF2;
constexpr uint8_t Rats = 0xE0;
constexpr uint8_t Ats[] = {0x03, 0x25, 0x80};  // FSC=64, FWI=8, no CID or NAD.

bool expired(uint32_t deadline) {
  return static_cast<int32_t>(millis() - deadline) >= 0;
}

bool readBytes(Register reg, uint8_t* buf, uint8_t len) {
  bus::Lock lock;
  Wire.beginTransmission(Address);
  Wire.write(reg);
  if (Wire.endTransmission(false) != 0) return false;
  if (Wire.requestFrom(static_cast<int>(Address), static_cast<int>(len)) != len) return false;
  for (uint8_t i = 0; i < len; ++i) buf[i] = static_cast<uint8_t>(Wire.read());
  return true;
}

bool writeBytes(Register reg, const uint8_t* buf, uint8_t len) {
  bus::Lock lock;
  Wire.beginTransmission(Address);
  Wire.write(reg);
  const size_t written = Wire.write(buf, len);
  return Wire.endTransmission() == 0 && written == len;
}

bool readReg(Register reg, uint8_t& val) { return readBytes(reg, &val, 1); }
bool writeReg(Register reg, uint8_t val) { return writeBytes(reg, &val, 1); }

bool resetFifo() {
  return writeReg(ComIrq, 0x7F) && writeReg(DivIrq, 0x7F) && writeReg(FifoLevel, 0x80);
}

uint8_t infLimit(uint8_t sizeCode) {
  constexpr uint16_t frameSizes[] = {16, 24, 32, 40, 48, 64, 96, 128, 256};
  if (sizeCode >= sizeof(frameSizes) / sizeof(frameSizes[0])) return 0;
  return static_cast<uint8_t>(std::min<uint16_t>(frameSizes[sizeCode] - 3, FrameCapacity - 1));
}

bool isIBlock(uint8_t pcb) { return (pcb & ~(More | Sequence)) == IBlock; }
bool isRAck(uint8_t pcb) { return (pcb & ~Sequence) == RAck; }
bool isRNak(uint8_t pcb) { return (pcb & ~Sequence) == RNak; }

// AutoColl may pass the first received frame with its CRC still attached.
bool isRats(const uint8_t* data, int len) {
  if ((len != 2 && len != 4) || data[0] != Rats || (data[1] & 0x0F) == 0x0F) return false;
  if (len == 2) return true;
  uint16_t crcA = 0x6363;
  for (uint8_t i = 0; i < 2; ++i) {
    crcA ^= data[i];
    for (uint8_t bit = 0; bit < 8; ++bit) crcA = (crcA >> 1) ^ ((crcA & 1) ? 0x8408 : 0);
  }
  return data[2] == (crcA & 0xFF) && data[3] == (crcA >> 8);
}
}  // namespace

bool Si512::begin(int rstPin) {
  rst_ = rstPin;
  pinMode(rst_, OUTPUT);
  digitalWrite(rst_, LOW);
  pinMode(PIN_NFC_IRQ, INPUT_PULLDOWN);
  delay(2);
  return wake();
}

bool Si512::wake() {
  if (awake_) return true;
  digitalWrite(rst_, HIGH);
  delay(5);
  uint8_t version = 0;
  for (uint8_t attempt = 0; attempt < 3; ++attempt) {
    if (readReg(Version, version) && version == 0x82) {
      awake_ = true;
      rfOn_ = false;
      return true;
    }
    delay(2);
  }
  digitalWrite(rst_, LOW);
  return false;
}

bool Si512::powerDown() {
  digitalWrite(rst_, LOW);
  awake_ = rfOn_ = isoDep_ = targetReplyDue_ = false;
  return true;
}

bool Si512::prepare(bool reader) {
  if (!wake()) return false;
  reader_ = reader;
  isoDep_ = targetReplyDue_ = false;
  lastTargetLen_ = 0;
  // CRC-A preset, 106 kb/s NFC-A, complementary driver polarity and CMOS IRQ.
  return writeReg(Command, Idle)
      && writeReg(Control, reader ? Initiator : 0)
      && writeReg(Mode, reader ? ReaderMode : TargetMode)
      && writeReg(TxControl, reader ? (0x80 | RfDrivers) : 0x80)
      && writeReg(TxAuto, reader ? 0x40 : 0)
      && writeReg(MifNfc, 0x62)
      && writeReg(DivEn, 0x80)
      && writeReg(ComEn, RxIrq | ErrorIrq)
      && crc(true) && resetFifo();
}

bool Si512::rfField(bool on) {
  if (!on) {
    rfOn_ = isoDep_ = targetReplyDue_ = false;
    return !awake_ || (writeReg(Command, Idle) && writeReg(TxControl, 0x80));
  }
  rfOn_ = prepare(true);
  if (rfOn_) delay(5);  // Guard time for the reader's RF field.
  return rfOn_;
}

bool Si512::crc(bool enabled) {
  const uint8_t setting = enabled ? CrcEnabled : 0;
  return writeReg(TxMode, setting) && writeReg(RxMode, setting);
}

bool Si512::sendFrame(const uint8_t* data, uint8_t len, uint8_t tailBits) {
  if (len == 0 || len > MaxFrame) return false;
  // In target mode AutoColl already put the modem in Transceive. Preserve the
  // activation state and let StartSend arm the response to the last frame.
  if (reader_ && !writeReg(Command, Idle)) return false;
  return resetFifo() && writeBytes(FifoData, data, len)
      && writeReg(BitFraming, tailBits)
      && (!reader_ || writeReg(Command, Transceive))
      && writeReg(BitFraming, StartSend | tailBits);
}

int Si512::receiveFrame(uint8_t* data, uint8_t capacity, uint32_t deadline, uint8_t* tailBits) {
  uint8_t irq = 0;
  do {
    if (!readReg(ComIrq, irq)) return -1;
    if (irq & RxIrq) {
      uint8_t errors = 0;
      uint8_t size = 0;
      uint8_t control = 0;
      if (!readReg(Error, errors) || errors != 0
          || !readReg(FifoLevel, size) || size == 0 || size > capacity
          || !readReg(Control, control) || !readBytes(FifoData, data, size)
          || !writeReg(ComIrq, 0x7F)) return -1;
      if (tailBits) *tailBits = control & 7;
      else if (control & 7) return -1;
      return size;
    }
    if (irq & ErrorIrq) return -1;
    // IRQ can become active as we clear the previous status. Poll once per
    // tick as well so initialization and bus recovery do not depend on an edge.
    if (!digitalRead(PIN_NFC_IRQ)) delay(1);
  } while (!expired(deadline));
  return 0;
}

int Si512::exchangeFrame(const uint8_t* tx, uint8_t len, uint8_t* rx, uint32_t deadline) {
  return !expired(deadline) && sendFrame(tx, len) ? receiveFrame(rx, MaxFrame, deadline) : -1;
}

bool Si512::inListPassiveTarget(uint8_t* uid, uint8_t& uidLen, uint8_t& sak, uint16_t timeoutMs) {
  uidLen = 0;
  isoDep_ = false;
  if (!rfOn_ || !crc(false)) return false;
  const uint32_t deadline = millis() + timeoutMs;
  const uint8_t wupa = 0x52;
  uint8_t frame[MaxFrame];
  if (!sendFrame(&wupa, 1, 7) || receiveFrame(frame, sizeof(frame), deadline) != 2) return false;
  for (const uint8_t sel : {0x93, 0x95, 0x97}) {
    const uint8_t anticoll[] = {sel, 0x20};
    if (!crc(false) || exchangeFrame(anticoll, sizeof(anticoll), frame, deadline) != 5) return false;
    if ((frame[0] ^ frame[1] ^ frame[2] ^ frame[3]) != frame[4]) return false;
    const bool cascade = frame[0] == 0x88;
    if (uidLen + (cascade ? 3 : 4) > 10) return false;
    memcpy(uid + uidLen, frame + (cascade ? 1 : 0), cascade ? 3 : 4);
    uidLen += cascade ? 3 : 4;
    uint8_t select[] = {sel, 0x70, frame[0], frame[1], frame[2], frame[3], frame[4]};
    if (!crc(true) || exchangeFrame(select, sizeof(select), frame, deadline) != 1) return false;
    sak = frame[0];
    if (cascade != ((sak & 0x04) != 0)) return false;
    if (!cascade) return true;
  }
  return false;
}

bool Si512::selectIsoDep(uint32_t deadline) {
  const uint8_t rats[] = {Rats, static_cast<uint8_t>(FrameSizeCode << 4)};
  uint8_t ats[MaxFrame];
  const int size = exchangeFrame(rats, sizeof(rats), ats, deadline);
  if (size < 1 || size != ats[0]) return false;
  if (size > 1) {
    const uint8_t t0 = ats[1];
    const int interfaceBytes = ((t0 & 0x10) != 0) + ((t0 & 0x20) != 0) + ((t0 & 0x40) != 0);
    if ((t0 & 0x80) || size < 2 + interfaceBytes) return false;
    peerInfMax_ = infLimit(t0 & 0x0F);
  } else {
    peerInfMax_ = infLimit(2);
  }
  block_ = 0;
  isoDep_ = peerInfMax_ != 0;
  return isoDep_;
}

int Si512::exchangeIsoDepFrame(const uint8_t* tx, uint8_t len, uint8_t* rx, uint32_t deadline) {
  int n = exchangeFrame(tx, len, rx, deadline);
  while (n == 2 && rx[0] == Wtx) {
    const uint8_t multiplier = rx[1] & 0x3F;
    if (multiplier == 0 || multiplier > 59) return -1;
    const uint8_t reply[] = {Wtx, multiplier};
    n = exchangeFrame(reply, sizeof(reply), rx, deadline);
  }
  return n;
}

bool Si512::inDataExchange(const uint8_t* tx, uint8_t txLen, uint8_t* rx, uint8_t& rxLen, uint16_t timeoutMs) {
  const uint32_t deadline = millis() + timeoutMs;
  uint8_t frame[MaxFrame];
  // The application uses a two-byte READ command only for ISO14443-3 Type 2 tags.
  if (!isoDep_ && txLen == 2 && tx[0] == 0x30) {
    const int size = exchangeFrame(tx, txLen, frame, deadline);
    if (size < 1 || size > rxLen) return false;
    memcpy(rx, frame, size);
    rxLen = static_cast<uint8_t>(size);
    return true;
  }
  if (txLen == 0 || (!isoDep_ && !selectIsoDep(deadline))) return false;
  uint8_t next[MaxFrame];
  uint8_t sent = 0;
  int n = 0;
  while (sent < txLen) {
    const uint8_t count = std::min<uint8_t>(txLen - sent, peerInfMax_);
    const bool more = sent + count < txLen;
    next[0] = IBlock | block_ | (more ? More : 0);
    memcpy(next + 1, tx + sent, count);
    n = exchangeIsoDepFrame(next, count + 1, frame, deadline);
    if (n > 0 && isRNak(frame[0]) && (frame[0] & Sequence) == block_) {
      n = exchangeIsoDepFrame(next, count + 1, frame, deadline);
    }
    if (n < 1 || (frame[0] & Sequence) != block_) return false;
    sent += count;
    if (!more) break;
    if (n != 1 || !isRAck(frame[0])) return false;
    block_ ^= Sequence;
  }
  uint8_t received = 0;
  while (n > 1 && isIBlock(frame[0]) && (frame[0] & Sequence) == block_) {
    if (received + n - 1 > rxLen) return false;
    memcpy(rx + received, frame + 1, n - 1);
    received += static_cast<uint8_t>(n - 1);
    block_ ^= Sequence;
    if (!(frame[0] & More)) {
      rxLen = received;
      return true;
    }
    const uint8_t ack = RAck | block_;
    n = exchangeIsoDepFrame(&ack, 1, frame, deadline);
  }
  return false;
}

bool Si512::inRelease() {
  if (!rfOn_) return false;
  const uint8_t halt[] = {0x50, 0x00};
  uint8_t reply[MaxFrame];
  int n = 0;
  if (isoDep_) {
    const uint8_t request = Deselect;
    n = exchangeFrame(&request, 1, reply, millis() + 12);
  } else if (crc(true)) {
    n = exchangeFrame(halt, sizeof(halt), reply, millis() + 4);
  }
  isoDep_ = false;
  return n >= 0;
}

int Si512::tgInitAsTarget(uint8_t*, uint8_t& initLen, uint16_t timeoutMs) {
  initLen = 0;
  if (!prepare(false)) return -1;
  const uint32_t id = esp_random();
  uint8_t params[25] = {0x04, 0x00, static_cast<uint8_t>(id),
      static_cast<uint8_t>(id >> 8), static_cast<uint8_t>(id >> 16), 0x20,
      0x10, 0xFE};
  if (!writeBytes(FifoData, params, sizeof(params)) || !writeReg(Command, ConfigureTarget)) return -1;
  uint8_t state = 0;
  const uint32_t configDeadline = millis() + 4;
  do {
    if (!readReg(Command, state)) return -1;
  } while ((state & 0x0F) != Idle && !expired(configDeadline));
  if ((state & 0x0F) != Idle || !resetFifo() || !writeReg(Command, AutoColl)) return -1;
  uint8_t request[64];
  const int n = receiveFrame(request, sizeof(request), millis() + timeoutMs);
  if (n <= 0) {
    writeReg(Command, Idle);
    return n;
  }
  uint8_t status = 0;
  if (!readReg(Status2, status) || !(status & TargetActivated) || !isRats(request, n)) return -1;
  peerInfMax_ = infLimit(request[1] >> 4);
  if (!peerInfMax_ || !crc(true) || !sendFrame(Ats, sizeof(Ats))) return -1;
  block_ = 1;
  isoDep_ = true;
  return 1;
}

bool Si512::targetBlock(const uint8_t* data, uint8_t len) {
  if (!sendFrame(data, len)) return false;
  memcpy(lastTargetFrame_, data, len);
  lastTargetLen_ = len;
  return true;
}

int Si512::tgGetData(uint8_t* rx, uint8_t maxLen, uint16_t timeoutMs) {
  if (!isoDep_ || targetReplyDue_) return -1;
  const uint32_t deadline = millis() + timeoutMs;
  uint8_t received = 0;
  uint8_t frame[MaxFrame];
  while (!expired(deadline)) {
    const int n = receiveFrame(frame, sizeof(frame), deadline);
    if (n < 1) break;
    const uint8_t pcb = frame[0];
    if (n == 1 && pcb == Deselect) {
      if (sendFrame(frame, 1)) delay(1);  // Let the deselect response leave before switching roles.
      break;
    }
    if ((n == 1 && (isRAck(pcb) || isRNak(pcb)))
        || (isIBlock(pcb) && (pcb & Sequence) == block_)) {
      if (!lastTargetLen_ || !sendFrame(lastTargetFrame_, lastTargetLen_)) break;
      continue;
    }
    if (!isIBlock(pcb) || n < 2 || received + n - 1 > maxLen) break;
    memcpy(rx + received, frame + 1, n - 1);
    received += static_cast<uint8_t>(n - 1);
    block_ ^= Sequence;
    if (!(pcb & More)) {
      targetReplyDue_ = true;
      return received;
    }
    const uint8_t ack = RAck | block_;
    if (!targetBlock(&ack, 1)) break;
  }
  isoDep_ = false;
  writeReg(Command, Idle);
  return -1;
}

bool Si512::tgSetData(const uint8_t* tx, uint8_t len, uint16_t timeoutMs) {
  if (!isoDep_ || !targetReplyDue_ || len == 0) return false;
  uint8_t sent = 0;
  uint8_t frame[MaxFrame];
  const uint32_t deadline = millis() + timeoutMs;
  while (sent < len && !expired(deadline)) {
    const uint8_t count = std::min<uint8_t>(len - sent, peerInfMax_);
    const bool more = sent + count < len;
    frame[0] = IBlock | block_ | (more ? More : 0);
    memcpy(frame + 1, tx + sent, count);
    if (!targetBlock(frame, count + 1)) break;
    sent += count;
    if (!more) {
      targetReplyDue_ = false;
      return true;
    }
    uint8_t ack[MaxFrame];
    while (!expired(deadline)) {
      const int size = receiveFrame(ack, sizeof(ack), deadline);
      if (size == 1 && isRAck(ack[0]) && (ack[0] & Sequence) != block_) break;
      if (size != 1 || (!isRAck(ack[0]) && !isRNak(ack[0]))
          || !sendFrame(lastTargetFrame_, lastTargetLen_)) return false;
    }
    if (expired(deadline)) break;
    block_ ^= Sequence;
  }
  isoDep_ = targetReplyDue_ = false;
  return false;
}

#endif
