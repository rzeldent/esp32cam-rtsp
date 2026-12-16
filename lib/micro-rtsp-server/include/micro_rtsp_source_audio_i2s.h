#pragma once

#include <micro_rtsp_source_audio.h>

#include <stdint.h>

#include <driver/i2s_std.h>

// Captures audio from an I2S MEMS microphone, downsamples it to 8 kHz mono and encodes it to G.711 a-law so it can be streamed over RTP (payload 8).
//
// Example (ESP32CAM V2 with an INMP441 microphone):
//   micro_rtsp_source_audio_i2s audio(I2S_NUM_1, 2 /* bclk */, 14 /* ws */, 13 /* din */);
//   audio.begin();

class micro_rtsp_source_audio_i2s : public micro_rtsp_source_audio
{
public:
    // bclk_pin - I2S bit clock (BCK), ws_pin - word select (WS), data_pin - data in (DIN)
    micro_rtsp_source_audio_i2s(i2s_port_t i2s_port, int8_t bclk_pin, int8_t ws_pin, int8_t data_pin);
    virtual ~micro_rtsp_source_audio_i2s();
    micro_rtsp_source_audio_i2s(const micro_rtsp_source_audio_i2s &) = delete;
    micro_rtsp_source_audio_i2s &operator=(const micro_rtsp_source_audio_i2s &) = delete;

    // Initialize the I2S peripheral. Call once before the server starts.
    bool begin();

    // Audio is only streamed when the I2S microphone initialized successfully.
    virtual bool available() const override { return initialized_; }

    virtual bool update();

    virtual const uint8_t *data() const { return alaw_buffer_; }
    virtual size_t size() const { return alaw_size_; }
    virtual uint32_t sample_rate() const { return 8000; }
    virtual uint8_t channels() const { return 1; }

private:
    static uint8_t linear_to_alaw(int16_t sample);

    i2s_port_t i2s_port_;
    int8_t bclk_pin_;
    int8_t ws_pin_;
    int8_t data_pin_;
    i2s_chan_handle_t rx_channel_;
    bool initialized_;

    // DMA buffer holding raw 32-bit I2S frames (one 20 ms chunk at 16 kHz)
    static constexpr size_t pcm_buffer_capacity_ = 512;
    int32_t pcm_buffer_[pcm_buffer_capacity_];

    // Downsampled + a-law encoded output
    static constexpr size_t alaw_capacity_ = 1024;
    uint8_t alaw_buffer_[alaw_capacity_];
    size_t alaw_size_;
};
