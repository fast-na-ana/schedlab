// SHA-256, HMAC-SHA256, PBKDF2 and secure random helpers for password storage.
#pragma once

#include <array>
#include <cstdint>
#include <string>

namespace crypto {

using Digest = std::array<uint8_t, 32>;

Digest sha256(const std::string& data);
Digest hmacSha256(const std::string& key, const std::string& message);
Digest pbkdf2Sha256(const std::string& password, const std::string& salt, int iterations);

std::string toHex(const uint8_t* data, size_t len);
std::string toHex(const Digest& d);
std::string randomHex(size_t bytes);
bool constantTimeEquals(const std::string& a, const std::string& b);

}  // namespace crypto
