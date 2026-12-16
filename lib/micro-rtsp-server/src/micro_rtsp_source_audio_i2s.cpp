#include <esp32-hal-log.h>

#include "micro_rtsp_source_audio_i2s.h"

// Captures 16 kHz mono 16-bit PCM and downsamples it to 8 kHz before encoding to G.711 a-law (one byte per sample).
static constexpr uint32_t i2s_sample_rate = 16000;
static constexpr uint32_t output_sample_rate = 8000;

micro_rtsp_source_audio_i2s::micro_rtsp_source_audio_i2s(i2s_port_t i2s_port, int8_t bclk_pin, int8_t ws_pin, int8_t data_pin)
    : i2s_port_(i2s_port), bclk_pin_(bclk_pin), ws_pin_(ws_pin), data_pin_(data_pin), rx_channel_(nullptr), initialized_(false), alaw_size_(0)
{
}

micro_rtsp_source_audio_i2s::~micro_rtsp_source_audio_i2s()
{
    if (initialized_)
    {
        auto err = i2s_channel_disable(rx_channel_);
        if (err != ESP_OK)
            log_e("I2S channel disable failed: 0x%x", err);
        err = i2s_del_channel(rx_channel_);
        if (err != ESP_OK)
            log_e("I2S channel delete failed: 0x%x", err);
    }
}

bool micro_rtsp_source_audio_i2s::begin()
{
    if (initialized_)
        return true;

    auto channel_config = i2s_chan_config_t I2S_CHANNEL_DEFAULT_CONFIG(i2s_port_, I2S_ROLE_MASTER);
    channel_config.dma_desc_num = 8;
    channel_config.dma_frame_num = 64;
    channel_config.intr_priority = 1;

    auto config = i2s_std_config_t{};
    config.clk_cfg = i2s_std_clk_config_t I2S_STD_CLK_DEFAULT_CONFIG(i2s_sample_rate);
    config.slot_cfg = i2s_std_slot_config_t I2S_STD_PHILIPS_SLOT_DEFAULT_CONFIG(I2S_DATA_BIT_WIDTH_32BIT, I2S_SLOT_MODE_MONO);
    config.gpio_cfg.mclk = I2S_GPIO_UNUSED;
    config.gpio_cfg.bclk = static_cast<gpio_num_t>(bclk_pin_);
    config.gpio_cfg.ws = static_cast<gpio_num_t>(ws_pin_);
    config.gpio_cfg.dout = I2S_GPIO_UNUSED;
    config.gpio_cfg.din = static_cast<gpio_num_t>(data_pin_);

    auto err = i2s_new_channel(&channel_config, nullptr, &rx_channel_);
    if (err != ESP_OK)
    {
        log_e("I2S channel allocation failed: 0x%x", err);
        return false;
    }

    err = i2s_channel_init_std_mode(rx_channel_, &config);
    if (err == ESP_OK)
        err = i2s_channel_enable(rx_channel_);
    if (err != ESP_OK)
    {
        log_e("I2S channel initialization failed: 0x%x", err);
        auto delete_err = i2s_del_channel(rx_channel_);
        if (delete_err != ESP_OK)
            log_e("I2S channel delete failed: 0x%x", delete_err);
        rx_channel_ = nullptr;
        return false;
    }

    initialized_ = true;
    log_i("I2S microphone initialized (bclk=%d, ws=%d, din=%d)", bclk_pin_, ws_pin_, data_pin_);
    return true;
}

bool micro_rtsp_source_audio_i2s::update()
{
    if (!initialized_)
        return false;

    // Read one chunk of 16 kHz 32-bit I2S frames (20 ms -> 320 frames -> 1280 bytes)
    const size_t samples_to_read = (i2s_sample_rate * 20) / 1000;
    const size_t bytes_to_read = samples_to_read * sizeof(int32_t);

    size_t bytes_read = 0;
    auto err = i2s_channel_read(rx_channel_, pcm_buffer_, bytes_to_read, &bytes_read, 20);
    if (err != ESP_OK && (err != ESP_ERR_TIMEOUT || bytes_read == 0))
    {
        log_e("I2S read failed: 0x%x", err);
        return false;
    }

    const size_t samples_read = bytes_read / sizeof(int32_t);
    // Downsample 16 kHz -> 8 kHz (take every second sample) and encode a-law
    alaw_size_ = 0;
    for (size_t i = 0; i < samples_read && alaw_size_ < alaw_capacity_; i += 2)
    {
        // INMP441 data is 24-bit, left-justified in a 32-bit frame.
        const auto pcm = static_cast<int16_t>(pcm_buffer_[i] >> 8);
        alaw_buffer_[alaw_size_++] = linear_to_alaw(pcm);
    }

    return alaw_size_ > 0;
}

// G.711 a-law encoder (ITU-T G.711), 16 bit PCM in -> 8 bit a-law out.
uint8_t micro_rtsp_source_audio_i2s::linear_to_alaw(int16_t pcm)
{
    uint8_t sign = (pcm >> 8) & 0x80;
    if (sign != 0)
        pcm = (int16_t)-pcm;

    if (pcm > 32635)
        pcm = 32635;

    uint8_t exponent = 7;
    uint16_t exp_mask = 0x4000;
    while (exponent > 0 && (pcm & exp_mask) == 0)
    {
        exponent--;
        exp_mask >>= 1;
    }

    uint8_t mantissa = (pcm >> (exponent + 3)) & 0x0f;
    uint8_t alaw = sign | (uint8_t)(exponent << 4) | mantissa;

    // European (even bit) toggle, RFC 3551 PCMA
    return (uint8_t)(alaw ^ 0x55);
}
