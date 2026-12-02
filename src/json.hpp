// Minimal JSON value, parser and serializer (no external dependencies).
#pragma once

#include <cmath>
#include <cstdint>
#include <cstdio>
#include <stdexcept>
#include <string>
#include <utility>
#include <vector>

namespace json {

struct ParseError : std::runtime_error {
  using std::runtime_error::runtime_error;
};

class Value {
 public:
  enum class Type { Null, Bool, Number, String, Array, Object };
  using Array = std::vector<Value>;
  using Member = std::pair<std::string, Value>;
  using Object = std::vector<Member>;

  Value() = default;
  Value(std::nullptr_t) {}
  Value(bool b) : t_(Type::Bool), b_(b) {}
  Value(int n) : t_(Type::Number), n_(n) {}
  Value(unsigned n) : t_(Type::Number), n_(n) {}
  Value(long n) : t_(Type::Number), n_(static_cast<double>(n)) {}
  Value(unsigned long n) : t_(Type::Number), n_(static_cast<double>(n)) {}
  Value(long long n) : t_(Type::Number), n_(static_cast<double>(n)) {}
  Value(unsigned long long n) : t_(Type::Number), n_(static_cast<double>(n)) {}
  Value(double n) : t_(Type::Number), n_(n) {}
  Value(const char* s) : t_(Type::String), s_(s) {}
  Value(std::string s) : t_(Type::String), s_(std::move(s)) {}

  static Value array() { Value v; v.t_ = Type::Array; return v; }
  static Value object() { Value v; v.t_ = Type::Object; return v; }

  Type type() const { return t_; }
  bool isNull() const { return t_ == Type::Null; }
  bool isBool() const { return t_ == Type::Bool; }
  bool isNumber() const { return t_ == Type::Number; }
  bool isString() const { return t_ == Type::String; }
  bool isArray() const { return t_ == Type::Array; }
  bool isObject() const { return t_ == Type::Object; }

  double num(double def = 0) const { return t_ == Type::Number ? n_ : def; }
  long long ll(long long def = 0) const {
    if (t_ != Type::Number || !std::isfinite(n_)) return def;
    if (n_ > 9e18 || n_ < -9e18) return def;
    return std::llround(n_);
  }
  int integer(int def = 0) const {
    long long v = ll(def);
    if (v > 2147483647LL || v < -2147483647LL) return def;
    return static_cast<int>(v);
  }
  bool boolean(bool def = false) const { return t_ == Type::Bool ? b_ : def; }
  const std::string& str() const {
    static const std::string empty;
    return t_ == Type::String ? s_ : empty;
  }
  std::string str(const std::string& def) const { return t_ == Type::String ? s_ : def; }

  const Array& items() const {
    static const Array empty;
    return t_ == Type::Array ? a_ : empty;
  }
  Array& items() {
    if (t_ != Type::Array) { *this = array(); }
    return a_;
  }
  const Object& members() const {
    static const Object empty;
    return t_ == Type::Object ? o_ : empty;
  }

  size_t size() const {
    if (t_ == Type::Array) return a_.size();
    if (t_ == Type::Object) return o_.size();
    return 0;
  }

  bool has(const std::string& key) const {
    if (t_ != Type::Object) return false;
    for (const auto& m : o_) if (m.first == key) return true;
    return false;
  }

  const Value& operator[](const std::string& key) const {
    static const Value null;
    if (t_ != Type::Object) return null;
    for (const auto& m : o_) if (m.first == key) return m.second;
    return null;
  }
  // Read-only lookup that never inserts (safe on non-const values).
  const Value& get(const std::string& key) const { return (*this)[key]; }
  Value& operator[](const std::string& key) {
    if (t_ != Type::Object) { *this = object(); }
    for (auto& m : o_) if (m.first == key) return m.second;
    o_.emplace_back(key, Value());
    return o_.back().second;
  }
  const Value& at(size_t i) const {
    static const Value null;
    return (t_ == Type::Array && i < a_.size()) ? a_[i] : null;
  }
  Value& at(size_t i) { return a_.at(i); }

  void push(Value v) {
    if (t_ != Type::Array) { *this = array(); }
    a_.push_back(std::move(v));
  }
  bool erase(const std::string& key) {
    if (t_ != Type::Object) return false;
    for (auto it = o_.begin(); it != o_.end(); ++it) {
      if (it->first == key) { o_.erase(it); return true; }
    }
    return false;
  }

  std::string dump() const {
    std::string out;
    dumpTo(out);
    return out;
  }

  void dumpTo(std::string& out) const {
    switch (t_) {
      case Type::Null: out += "null"; break;
      case Type::Bool: out += b_ ? "true" : "false"; break;
      case Type::Number: dumpNumber(out, n_); break;
      case Type::String: dumpString(out, s_); break;
      case Type::Array: {
        out += '[';
        for (size_t i = 0; i < a_.size(); ++i) {
          if (i) out += ',';
          a_[i].dumpTo(out);
        }
        out += ']';
        break;
      }
      case Type::Object: {
        out += '{';
        for (size_t i = 0; i < o_.size(); ++i) {
          if (i) out += ',';
          dumpString(out, o_[i].first);
          out += ':';
          o_[i].second.dumpTo(out);
        }
        out += '}';
        break;
      }
    }
  }

  static Value parse(const std::string& text) {
    Parser p{text, 0, 0};
    p.ws();
    Value v = p.value();
    p.ws();
    if (p.i != text.size()) throw ParseError("unexpected trailing characters");
    return v;
  }

 private:
  Type t_ = Type::Null;
  bool b_ = false;
  double n_ = 0;
  std::string s_;
  Array a_;
  Object o_;

  static void dumpNumber(std::string& out, double n) {
    if (!std::isfinite(n)) { out += "null"; return; }
    char buf[32];
    if (n == std::floor(n) && std::fabs(n) < 1e15) {
      std::snprintf(buf, sizeof buf, "%lld", static_cast<long long>(n));
    } else {
      std::snprintf(buf, sizeof buf, "%.10g", n);
    }
    out += buf;
  }

  static void dumpString(std::string& out, const std::string& s) {
    out += '"';
    for (unsigned char c : s) {
      switch (c) {
        case '"': out += "\\\""; break;
        case '\\': out += "\\\\"; break;
        case '\n': out += "\\n"; break;
        case '\r': out += "\\r"; break;
        case '\t': out += "\\t"; break;
        case '\b': out += "\\b"; break;
        case '\f': out += "\\f"; break;
        default:
          if (c < 0x20) {
            char buf[8];
            std::snprintf(buf, sizeof buf, "\\u%04x", c);
            out += buf;
          } else {
            out += static_cast<char>(c);
          }
      }
    }
    out += '"';
  }

  struct Parser {
    const std::string& s;
    size_t i;
    int depth;

    [[noreturn]] void fail(const char* msg) {
      throw ParseError(std::string(msg) + " at offset " + std::to_string(i));
    }
    void ws() {
      while (i < s.size() && (s[i] == ' ' || s[i] == '\n' || s[i] == '\r' || s[i] == '\t')) ++i;
    }
    bool match(const char* lit) {
      size_t k = 0;
      while (lit[k]) {
        if (i + k >= s.size() || s[i + k] != lit[k]) return false;
        ++k;
      }
      i += k;
      return true;
    }

    Value value() {
      if (i >= s.size()) fail("unexpected end of input");
      char c = s[i];
      if (c == '{') return object();
      if (c == '[') return arr();
      if (c == '"') return Value(string());
      if (match("true")) return Value(true);
      if (match("false")) return Value(false);
      if (match("null")) return Value();
      if (c == '-' || (c >= '0' && c <= '9')) return number();
      fail("unexpected character");
    }

    Value object() {
      if (++depth > 64) fail("nesting too deep");
      ++i;  // {
      Value v = Value::object();
      ws();
      if (i < s.size() && s[i] == '}') { ++i; --depth; return v; }
      for (;;) {
        ws();
        if (i >= s.size() || s[i] != '"') fail("expected string key");
        std::string key = string();
        ws();
        if (i >= s.size() || s[i] != ':') fail("expected ':'");
        ++i;
        ws();
        v[key] = value();
        ws();
        if (i < s.size() && s[i] == ',') { ++i; continue; }
        if (i < s.size() && s[i] == '}') { ++i; break; }
        fail("expected ',' or '}'");
      }
      --depth;
      return v;
    }

    Value arr() {
      if (++depth > 64) fail("nesting too deep");
      ++i;  // [
      Value v = Value::array();
      ws();
      if (i < s.size() && s[i] == ']') { ++i; --depth; return v; }
      for (;;) {
        ws();
        v.push(value());
        ws();
        if (i < s.size() && s[i] == ',') { ++i; continue; }
        if (i < s.size() && s[i] == ']') { ++i; break; }
        fail("expected ',' or ']'");
      }
      --depth;
      return v;
    }

    Value number() {
      size_t start = i;
      if (s[i] == '-') ++i;
      while (i < s.size() && ((s[i] >= '0' && s[i] <= '9') || s[i] == '.' || s[i] == 'e' ||
                              s[i] == 'E' || s[i] == '+' || s[i] == '-')) {
        ++i;
      }
      std::string tok = s.substr(start, i - start);
      char* end = nullptr;
      double d = std::strtod(tok.c_str(), &end);
      if (!end || *end != '\0') fail("invalid number");
      return Value(d);
    }

    static void appendUtf8(std::string& out, uint32_t cp) {
      if (cp < 0x80) {
        out += static_cast<char>(cp);
      } else if (cp < 0x800) {
        out += static_cast<char>(0xC0 | (cp >> 6));
        out += static_cast<char>(0x80 | (cp & 0x3F));
      } else if (cp < 0x10000) {
        out += static_cast<char>(0xE0 | (cp >> 12));
        out += static_cast<char>(0x80 | ((cp >> 6) & 0x3F));
        out += static_cast<char>(0x80 | (cp & 0x3F));
      } else {
        out += static_cast<char>(0xF0 | (cp >> 18));
        out += static_cast<char>(0x80 | ((cp >> 12) & 0x3F));
        out += static_cast<char>(0x80 | ((cp >> 6) & 0x3F));
        out += static_cast<char>(0x80 | (cp & 0x3F));
      }
    }

    uint32_t hex4() {
      if (i + 4 > s.size()) fail("bad unicode escape");
      uint32_t v = 0;
      for (int k = 0; k < 4; ++k) {
        char c = s[i++];
        v <<= 4;
        if (c >= '0' && c <= '9') v |= c - '0';
        else if (c >= 'a' && c <= 'f') v |= c - 'a' + 10;
        else if (c >= 'A' && c <= 'F') v |= c - 'A' + 10;
        else fail("bad unicode escape");
      }
      return v;
    }

    std::string string() {
      ++i;  // opening quote
      std::string out;
      for (;;) {
        if (i >= s.size()) fail("unterminated string");
        char c = s[i++];
        if (c == '"') break;
        if (static_cast<unsigned char>(c) < 0x20) fail("control character in string");
        if (c != '\\') { out += c; continue; }
        if (i >= s.size()) fail("unterminated escape");
        char e = s[i++];
        switch (e) {
          case '"': out += '"'; break;
          case '\\': out += '\\'; break;
          case '/': out += '/'; break;
          case 'b': out += '\b'; break;
          case 'f': out += '\f'; break;
          case 'n': out += '\n'; break;
          case 'r': out += '\r'; break;
          case 't': out += '\t'; break;
          case 'u': {
            uint32_t cp = hex4();
            if (cp >= 0xD800 && cp <= 0xDBFF && i + 1 < s.size() && s[i] == '\\' && s[i + 1] == 'u') {
              i += 2;
              uint32_t lo = hex4();
              if (lo >= 0xDC00 && lo <= 0xDFFF) cp = 0x10000 + ((cp - 0xD800) << 10) + (lo - 0xDC00);
              else cp = 0xFFFD;
            } else if (cp >= 0xD800 && cp <= 0xDFFF) {
              cp = 0xFFFD;
            }
            appendUtf8(out, cp);
            break;
          }
          default: fail("invalid escape");
        }
      }
      return out;
    }
  };
};

}  // namespace json
