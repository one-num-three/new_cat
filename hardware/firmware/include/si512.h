#pragma once

#include <stdint.h>

// Si512 NFC-A reader and ISO-DEP target for the Strap-Halo board.
class Si512 {
 public:
  bool begin(int rstPin);
  bool wake();
  bool powerDown();
  bool rfField(bool on);

  bool inListPassiveTarget(uint8_t* uid, uint8_t& uidLen, uint8_t& sak, uint16_t timeoutMs);
  bool inDataExchange(const uint8_t* tx, uint8_t txLen, uint8_t* rx, uint8_t& rxLen, uint16_t timeoutMs);
  bool inRelease();

  int tgInitAsTarget(uint8_t* initRx, uint8_t& initLen, uint16_t timeoutMs);
  int tgGetData(uint8_t* rx, uint8_t maxLen, uint16_t timeoutMs);
  bool tgSetData(const uint8_t* tx, uint8_t len, uint16_t timeoutMs);

 private:
  static constexpr uint8_t MaxFrame = 62;  // 64-byte FIFO, with room for CRC-A.

  bool prepare(bool reader);
  bool crc(bool enabled);
  bool sendFrame(const uint8_t* data, uint8_t len, uint8_t tailBits = 0);
  int receiveFrame(uint8_t* data, uint8_t capacity, uint32_t deadline, uint8_t* tailBits = nullptr);
  int exchangeFrame(const uint8_t* tx, uint8_t len, uint8_t* rx, uint32_t deadline);
  int exchangeIsoDepFrame(const uint8_t* tx, uint8_t len, uint8_t* rx, uint32_t deadline);
  bool targetBlock(const uint8_t* data, uint8_t len);
  bool selectIsoDep(uint32_t deadline);

  int rst_ = -1;
  bool awake_ = false;
  bool rfOn_ = false;
  bool reader_ = true;
  bool isoDep_ = false;
  bool targetReplyDue_ = false;
  uint8_t block_ = 0;
  uint8_t peerInfMax_ = MaxFrame - 1;
  uint8_t lastTargetLen_ = 0;
  uint8_t lastTargetFrame_[MaxFrame] = {};
};
