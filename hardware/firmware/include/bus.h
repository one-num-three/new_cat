#pragma once
#include <Arduino.h>
#include <Wire.h>
#include <freertos/FreeRTOS.h>
#include <freertos/semphr.h>

// IMU 主循环与 NFC 任务共享 I2C 总线。
namespace bus {
void begin();
// I2C 总线死锁自愈：输出 9 个 SCL 脉冲 + STOP 条件并重建 Wire
void recover();
extern SemaphoreHandle_t i2cMutex;

struct Lock {
  Lock() { xSemaphoreTake(i2cMutex, portMAX_DELAY); }
  ~Lock() { xSemaphoreGive(i2cMutex); }
};
}  // namespace bus
