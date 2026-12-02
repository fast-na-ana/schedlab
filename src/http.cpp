#include "http.hpp"

#include <arpa/inet.h>
#include <netinet/in.h>
#include <netinet/tcp.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <unistd.h>

#include <cctype>
#include <cstring>
#include <fstream>
#include <sstream>
#include <thread>

namespace http {
namespace {

constexpr size_t kMaxHeader = 64 * 1024;
constexpr size_t kMaxBody = 2 * 1024 * 1024;

std::string lower(std::string s) {
  for (auto& c : s) c = static_cast<char>(std::tolower(static_cast<unsigned char>(c)));
  return s;
}

std::string trim(const std::string& s) {
  size_t a = 0, b = s.size();
  while (a < b && std::isspace(static_cast<unsigned char>(s[a]))) ++a;
  while (b > a && std::isspace(static_cast<unsigned char>(s[b - 1]))) --b;
  return s.substr(a, b - a);
}

std::string urlDecode(const std::string& s) {
  std::string out;
  for (size_t i = 0; i < s.size(); ++i) {
    if (s[i] == '%' && i + 2 < s.size() && std::isxdigit(static_cast<unsigned char>(s[i + 1])) &&
        std::isxdigit(static_cast<unsigned char>(s[i + 2]))) {
      out += static_cast<char>(std::stoi(s.substr(i + 1, 2), nullptr, 16));
      i += 2;
    } else {
      out += s[i];
    }
  }
  return out;
}

std::vector<std::string> splitPath(const std::string& path) {
  std::vector<std::string> parts;
  std::string cur;
  for (char c : path) {
    if (c == '/') {
      if (!cur.empty()) parts.push_back(cur);
      cur.clear();
    } else {
      cur += c;
    }
  }
  if (!cur.empty()) parts.push_back(cur);
  return parts;
}

const char* reason(int code) {
  switch (code) {
    case 200: return "OK";
    case 201: return "Created";
    case 204: return "No Content";
    case 400: return "Bad Request";
    case 401: return "Unauthorized";
    case 403: return "Forbidden";
    case 404: return "Not Found";
    case 405: return "Method Not Allowed";
    case 409: return "Conflict";
    case 413: return "Payload Too Large";
    case 422: return "Unprocessable Entity";
    case 500: return "Internal Server Error";
    default: return "OK";
  }
}

std::string mimeFor(const std::string& path) {
  auto dot = path.rfind('.');
  std::string ext = dot == std::string::npos ? "" : lower(path.substr(dot + 1));
  if (ext == "html") return "text/html; charset=utf-8";
  if (ext == "css") return "text/css; charset=utf-8";
  if (ext == "js" || ext == "mjs") return "text/javascript; charset=utf-8";
  if (ext == "json") return "application/json; charset=utf-8";
  if (ext == "svg") return "image/svg+xml";
  if (ext == "png") return "image/png";
  if (ext == "ico") return "image/x-icon";
  if (ext == "woff2") return "font/woff2";
  if (ext == "txt" || ext == "md") return "text/plain; charset=utf-8";
  return "application/octet-stream";
}

bool sendAll(int fd, const std::string& data) {
  size_t sent = 0;
  while (sent < data.size()) {
    ssize_t n = ::send(fd, data.data() + sent, data.size() - sent, MSG_NOSIGNAL);
    if (n <= 0) return false;
    sent += static_cast<size_t>(n);
  }
  return true;
}

}  // namespace

std::string Request::header(const std::string& name) const {
  std::string key = lower(name);
  for (const auto& h : headers) if (h.first == key) return h.second;
  return "";
}

std::string Request::cookie(const std::string& name) const {
  std::string all = header("cookie");
  std::stringstream ss(all);
  std::string part;
  while (std::getline(ss, part, ';')) {
    auto eq = part.find('=');
    if (eq == std::string::npos) continue;
    if (trim(part.substr(0, eq)) == name) return trim(part.substr(eq + 1));
  }
  return "";
}

void Response::json(const json::Value& v, int code) {
  status = code;
  contentType = "application/json; charset=utf-8";
  body = v.dump();
}

void Response::error(int code, const std::string& message) {
  json::Value v = json::Value::object();
  v["error"] = message;
  json(v, code);
}

void Server::route(const std::string& method, const std::string& pattern, Handler handler) {
  routes_.push_back({method, splitPath(pattern), std::move(handler)});
}

bool Server::listen(const std::string& host, int port, std::string* err) {
  fd_ = ::socket(AF_INET, SOCK_STREAM, 0);
  if (fd_ < 0) {
    if (err) *err = std::strerror(errno);
    return false;
  }
  int yes = 1;
  setsockopt(fd_, SOL_SOCKET, SO_REUSEADDR, &yes, sizeof yes);
  sockaddr_in addr{};
  addr.sin_family = AF_INET;
  addr.sin_port = htons(static_cast<uint16_t>(port));
  if (inet_pton(AF_INET, host.c_str(), &addr.sin_addr) != 1) {
    if (err) *err = "invalid host address " + host;
    return false;
  }
  if (::bind(fd_, reinterpret_cast<sockaddr*>(&addr), sizeof addr) != 0 || ::listen(fd_, 64) != 0) {
    if (err) *err = std::strerror(errno);
    ::close(fd_);
    fd_ = -1;
    return false;
  }
  return true;
}

void Server::run() {
  for (;;) {
    int client = ::accept(fd_, nullptr, nullptr);
    if (client < 0) {
      if (errno == EINTR) continue;
      continue;
    }
    std::thread([this, client] { handleConnection(client); }).detach();
  }
}

void Server::handleConnection(int fd) {
  timeval tv{15, 0};
  setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &tv, sizeof tv);
  int one = 1;
  setsockopt(fd, IPPROTO_TCP, TCP_NODELAY, &one, sizeof one);

  std::string buf;
  char chunk[16384];
  size_t headerEnd = std::string::npos;
  while (headerEnd == std::string::npos) {
    ssize_t n = ::recv(fd, chunk, sizeof chunk, 0);
    if (n <= 0) { ::close(fd); return; }
    buf.append(chunk, static_cast<size_t>(n));
    headerEnd = buf.find("\r\n\r\n");
    if (headerEnd == std::string::npos && buf.size() > kMaxHeader) { ::close(fd); return; }
  }

  Request req;
  Response res;
  std::stringstream head(buf.substr(0, headerEnd));
  std::string line;
  std::getline(head, line);
  if (!line.empty() && line.back() == '\r') line.pop_back();
  {
    std::stringstream rl(line);
    std::string target, version;
    rl >> req.method >> target >> version;
    auto q = target.find('?');
    req.path = urlDecode(target.substr(0, q));
    if (q != std::string::npos) req.query = target.substr(q + 1);
  }
  size_t contentLength = 0;
  while (std::getline(head, line)) {
    if (!line.empty() && line.back() == '\r') line.pop_back();
    auto colon = line.find(':');
    if (colon == std::string::npos) continue;
    std::string name = lower(trim(line.substr(0, colon)));
    std::string value = trim(line.substr(colon + 1));
    if (name == "content-length") {
      try { contentLength = static_cast<size_t>(std::stoull(value)); } catch (...) { contentLength = 0; }
    }
    req.headers.emplace_back(name, value);
  }

  if (contentLength > kMaxBody) {
    res.error(413, "Request body too large");
  } else {
    req.body = buf.substr(headerEnd + 4);
    while (req.body.size() < contentLength) {
      ssize_t n = ::recv(fd, chunk, sizeof chunk, 0);
      if (n <= 0) { ::close(fd); return; }
      req.body.append(chunk, static_cast<size_t>(n));
    }
    req.body.resize(contentLength);
    try {
      dispatch(req, res);
    } catch (const json::ParseError& e) {
      res.error(400, std::string("Malformed JSON: ") + e.what());
    } catch (const std::exception& e) {
      res.error(500, e.what());
    }
  }

  std::string out = "HTTP/1.1 " + std::to_string(res.status) + " " + reason(res.status) + "\r\n";
  out += "Content-Type: " + res.contentType + "\r\n";
  out += "Content-Length: " + std::to_string(res.body.size()) + "\r\n";
  out += "Connection: close\r\n";
  out += "X-Content-Type-Options: nosniff\r\n";
  out += "Referrer-Policy: same-origin\r\n";
  for (const auto& h : res.headers) out += h.first + ": " + h.second + "\r\n";
  out += "\r\n";
  if (req.method != "HEAD") out += res.body;
  sendAll(fd, out);
  ::shutdown(fd, SHUT_WR);
  ::close(fd);
}

void Server::dispatch(Request& req, Response& res) {
  const auto parts = splitPath(req.path);
  bool pathMatched = false;
  for (const auto& r : routes_) {
    if (r.parts.size() != parts.size()) continue;
    std::vector<std::string> params;
    bool ok = true;
    for (size_t i = 0; i < parts.size() && ok; ++i) {
      if (!r.parts[i].empty() && r.parts[i][0] == ':') params.push_back(parts[i]);
      else ok = r.parts[i] == parts[i];
    }
    if (!ok) continue;
    pathMatched = true;
    if (r.method != req.method) continue;
    req.params = std::move(params);
    r.handler(req, res);
    return;
  }
  if (pathMatched) { res.error(405, "Method not allowed"); return; }
  if (req.path.rfind("/api/", 0) == 0) { res.error(404, "Unknown API endpoint"); return; }
  if (req.method != "GET" && req.method != "HEAD") { res.error(405, "Method not allowed"); return; }
  serveStatic(req, res);
}

void Server::serveStatic(const Request& req, Response& res) {
  std::string path = req.path;
  if (path.empty() || path == "/") path = "/index.html";
  for (const auto& part : splitPath(path)) {
    if (part == ".." || part[0] == '.') { res.error(404, "Not found"); return; }
  }
  std::string full = root_ + path;
  struct stat st{};
  if (stat(full.c_str(), &st) != 0 || !S_ISREG(st.st_mode)) {
    res.status = 404;
    res.contentType = "text/plain; charset=utf-8";
    res.body = "Not found";
    return;
  }
  std::ifstream in(full, std::ios::binary);
  std::stringstream ss;
  ss << in.rdbuf();
  res.status = 200;
  res.contentType = mimeFor(full);
  res.body = ss.str();
  res.headers.emplace_back("Cache-Control", "no-cache");
}

}  // namespace http
