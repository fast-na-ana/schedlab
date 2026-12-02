// A small, dependency-free HTTP/1.1 server (POSIX sockets, one thread per connection).
#pragma once

#include <functional>
#include <string>
#include <utility>
#include <vector>

#include "json.hpp"

namespace http {

struct Request {
  std::string method;
  std::string path;
  std::string query;
  std::string body;
  std::vector<std::pair<std::string, std::string>> headers;  // names lower-cased
  std::vector<std::string> params;                           // values captured by :param segments

  std::string header(const std::string& name) const;
  std::string cookie(const std::string& name) const;
};

struct Response {
  int status = 200;
  std::string contentType = "application/json; charset=utf-8";
  std::string body;
  std::vector<std::pair<std::string, std::string>> headers;

  void json(const json::Value& v, int code = 200);
  void error(int code, const std::string& message);
};

using Handler = std::function<void(const Request&, Response&)>;

class Server {
 public:
  void route(const std::string& method, const std::string& pattern, Handler handler);
  void setStaticRoot(const std::string& dir) { root_ = dir; }
  bool listen(const std::string& host, int port, std::string* err);
  void run();

 private:
  struct Route {
    std::string method;
    std::vector<std::string> parts;
    Handler handler;
  };

  void handleConnection(int fd);
  void dispatch(Request& req, Response& res);
  void serveStatic(const Request& req, Response& res);

  std::vector<Route> routes_;
  std::string root_;
  int fd_ = -1;
};

}  // namespace http
