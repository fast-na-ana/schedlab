#include "store.hpp"

#include <sys/stat.h>

#include <cstdio>
#include <fstream>
#include <iostream>
#include <sstream>

Store::Store(std::string dir) : dir_(std::move(dir)) { ::mkdir(dir_.c_str(), 0755); }

json::Value Store::read(const std::string& file, json::Value fallback) {
  std::ifstream in(dir_ + "/" + file);
  if (!in) return fallback;
  std::stringstream ss;
  ss << in.rdbuf();
  try {
    return json::Value::parse(ss.str());
  } catch (const std::exception& e) {
    std::cerr << "warning: could not read " << file << " (" << e.what() << "), starting fresh\n";
    return fallback;
  }
}

void Store::write(const std::string& file, const json::Value& v) {
  const std::string path = dir_ + "/" + file;
  const std::string tmp = path + ".tmp";
  {
    std::ofstream out(tmp, std::ios::trunc);
    out << v.dump();
  }
  std::rename(tmp.c_str(), path.c_str());
}

void Store::load() {
  users = read("users.json", json::Value::array());
  sessions = read("sessions.json", json::Value::object());
  scenarios = read("scenarios.json", json::Value::array());
  if (!users.isArray()) users = json::Value::array();
  if (!sessions.isObject()) sessions = json::Value::object();
  if (!scenarios.isArray()) scenarios = json::Value::array();
}

void Store::saveUsers() { write("users.json", users); }
void Store::saveSessions() { write("sessions.json", sessions); }
void Store::saveScenarios() { write("scenarios.json", scenarios); }

json::Value* Store::userById(const std::string& id) {
  for (auto& u : users.items()) if (u.get("id").str() == id) return &u;
  return nullptr;
}

json::Value* Store::userByEmail(const std::string& email) {
  for (auto& u : users.items()) if (u.get("email").str() == email) return &u;
  return nullptr;
}
