// JSON-file persistence for users, sessions and saved scenarios.
// All access must hold `mu`; files are rewritten atomically (temp file + rename).
#pragma once

#include <mutex>
#include <string>

#include "json.hpp"

class Store {
 public:
  explicit Store(std::string dir);

  void load();
  void saveUsers();
  void saveSessions();
  void saveScenarios();

  json::Value* userById(const std::string& id);
  json::Value* userByEmail(const std::string& email);

  std::mutex mu;
  json::Value users = json::Value::array();
  json::Value sessions = json::Value::object();  // sha256(token) -> {userId, expires}
  json::Value scenarios = json::Value::array();

 private:
  json::Value read(const std::string& file, json::Value fallback);
  void write(const std::string& file, const json::Value& v);
  std::string dir_;
};
