// SchedLab — CPU scheduling simulator.
// Entry point: wires the HTTP API to the scheduling engine, the real-process
// runner and the JSON store, and serves the web UI.

#include <limits.h>
#include <signal.h>
#include <sys/stat.h>
#include <unistd.h>

#include <algorithm>
#include <cctype>
#include <chrono>
#include <cstdlib>
#include <cstring>
#include <iostream>
#include <string>
#include <vector>

#include "crypto.hpp"
#include "http.hpp"
#include "json.hpp"
#include "realmode.hpp"
#include "scheduler.hpp"
#include "store.hpp"

using json::Value;

namespace {

constexpr int kPbkdf2Iterations = 60000;
constexpr long long kSessionTtlMs = 30LL * 24 * 3600 * 1000;
const char* kDemoEmail = "demo@schedlab.app";

long long nowMs() {
  return std::chrono::duration_cast<std::chrono::milliseconds>(
             std::chrono::system_clock::now().time_since_epoch())
      .count();
}

std::string trim(std::string s) {
  while (!s.empty() && std::isspace(static_cast<unsigned char>(s.back()))) s.pop_back();
  size_t a = 0;
  while (a < s.size() && std::isspace(static_cast<unsigned char>(s[a]))) ++a;
  return s.substr(a);
}

std::string lower(std::string s) {
  for (auto& c : s) c = static_cast<char>(std::tolower(static_cast<unsigned char>(c)));
  return s;
}

bool fileExists(const std::string& p) {
  struct stat st{};
  return stat(p.c_str(), &st) == 0;
}

std::string exeDir() {
  char buf[PATH_MAX];
  ssize_t n = readlink("/proc/self/exe", buf, sizeof buf - 1);
  if (n <= 0) return ".";
  buf[n] = '\0';
  std::string p(buf);
  auto slash = p.rfind('/');
  return slash == std::string::npos ? "." : p.substr(0, slash);
}

// ───────────────────────── workload parsing ─────────────────────────

bool parseWorkload(const Value& body, std::vector<sched::Process>& procs, sched::Config& cfg, std::string& err) {
  const Value& list = body.get("processes");
  if (!list.isArray()) { err = "Missing 'processes' array."; return false; }
  for (const Value& p : list.items()) {
    sched::Process proc;
    proc.id = trim(p.get("id").str());
    proc.arrival = p.get("arrival").integer(-1);
    proc.burst = p.get("burst").integer(-1);
    proc.priority = p.get("priority").integer(0);
    procs.push_back(proc);
  }
  const Value& c = body.get("config");
  std::string algo = c.get("algorithm").str("FCFS");
  if (!sched::parseAlgo(algo, cfg.algo)) { err = "Unknown algorithm '" + algo + "'."; return false; }
  cfg.quantum = c.get("quantum").integer(2);
  cfg.contextSwitch = c.get("contextSwitch").integer(0);
  cfg.lowerIsHigher = c.get("priorityOrder").str("low") != "high";
  cfg.agingInterval = c.get("aging").integer(0);
  const Value& m = c.get("mlfq");
  if (m.get("quanta").isArray()) {
    cfg.mlfqQuanta.clear();
    for (const Value& q : m.get("quanta").items()) cfg.mlfqQuanta.push_back(q.integer(-1));
  }
  cfg.boostPeriod = m.get("boost").integer(0);
  err = sched::validate(procs, cfg);
  return err.empty();
}

Value configJson(const sched::Config& cfg) {
  Value c = Value::object();
  c["algorithm"] = sched::algoKey(cfg.algo);
  c["quantum"] = cfg.quantum;
  c["contextSwitch"] = cfg.contextSwitch;
  c["priorityOrder"] = cfg.lowerIsHigher ? "low" : "high";
  c["aging"] = cfg.agingInterval;
  Value m = Value::object();
  Value q = Value::array();
  for (int x : cfg.mlfqQuanta) q.push(x);
  m["quanta"] = q;
  m["boost"] = cfg.boostPeriod;
  c["mlfq"] = m;
  return c;
}

Value processesJson(const std::vector<sched::Process>& procs) {
  Value arr = Value::array();
  for (const auto& p : procs) {
    Value o = Value::object();
    o["id"] = p.id;
    o["arrival"] = p.arrival;
    o["burst"] = p.burst;
    o["priority"] = p.priority;
    arr.push(o);
  }
  return arr;
}

Value intArray(const std::vector<int>& v) {
  Value a = Value::array();
  for (int x : v) a.push(x);
  return a;
}

Value resultJson(const std::vector<sched::Process>& procs, const sched::Config& cfg, const sched::Result& R,
                 bool full, double computeUs) {
  Value v = Value::object();
  v["algorithm"] = sched::algoKey(cfg.algo);
  v["name"] = sched::algoName(cfg.algo);
  v["config"] = configJson(cfg);

  Value slices = Value::array();
  for (const auto& s : R.slices) {
    Value o = Value::object();
    o["p"] = s.proc;
    o["s"] = s.start;
    o["e"] = s.end;
    o["l"] = s.level;
    slices.push(o);
  }
  v["slices"] = slices;

  Value ps = Value::array();
  for (size_t i = 0; i < procs.size(); ++i) {
    const auto& p = procs[i];
    const auto& s = R.stats[i];
    Value o = Value::object();
    o["id"] = p.id;
    o["arrival"] = p.arrival;
    o["burst"] = p.burst;
    o["priority"] = p.priority;
    o["completion"] = s.completion;
    o["turnaround"] = s.turnaround;
    o["waiting"] = s.waiting;
    o["response"] = s.response;
    o["firstRun"] = s.firstRun;
    ps.push(o);
  }
  v["processes"] = ps;

  Value sum = Value::object();
  sum["avgWaiting"] = R.avgWaiting;
  sum["avgTurnaround"] = R.avgTurnaround;
  sum["avgResponse"] = R.avgResponse;
  sum["cpuUtilization"] = R.cpuUtilization;
  sum["throughput"] = R.throughput;
  sum["makespan"] = R.makespan;
  sum["busyTime"] = R.busyTime;
  sum["idleTime"] = R.idleTime;
  sum["switchTime"] = R.switchTime;
  sum["contextSwitches"] = R.contextSwitches;
  sum["preemptions"] = R.preemptions;
  sum["maxWaiting"] = R.maxWaiting;
  v["summary"] = sum;
  v["computeUs"] = computeUs;

  if (full) {
    Value evs = Value::array();
    for (const auto& e : R.events) {
      Value o = Value::object();
      o["t"] = e.time;
      o["type"] = sched::eventKey(e.type);
      o["p"] = e.proc;
      o["a"] = e.a;
      o["b"] = e.b;
      evs.push(o);
    }
    v["events"] = evs;

    Value snaps = Value::array();
    for (const auto& s : R.snapshots) {
      Value o = Value::object();
      o["t"] = s.time;
      o["run"] = s.running;
      o["sw"] = s.switching;
      Value qs = Value::array();
      for (const auto& q : s.queues) qs.push(intArray(q));
      o["q"] = qs;
      o["rem"] = intArray(s.remaining);
      if (!s.priority.empty()) o["pr"] = intArray(s.priority);
      if (!s.level.empty()) o["lv"] = intArray(s.level);
      snaps.push(o);
    }
    v["snapshots"] = snaps;
  }
  return v;
}

sched::Result timedSimulate(const std::vector<sched::Process>& procs, const sched::Config& cfg, double& us) {
  auto a = std::chrono::steady_clock::now();
  sched::Result r = sched::simulate(procs, cfg);
  auto b = std::chrono::steady_clock::now();
  us = std::chrono::duration<double, std::micro>(b - a).count();
  return r;
}

// ───────────────────────── users & sessions ─────────────────────────

Value newStats() {
  Value s = Value::object();
  s["runs"] = 0;
  s["compares"] = 0;
  s["realRuns"] = 0;
  s["algos"] = Value::object();
  return s;
}

Value publicUser(const Value& u) {
  Value o = Value::object();
  o["id"] = u.get("id");
  o["name"] = u.get("name");
  o["email"] = u.get("email");
  o["createdAt"] = u.get("createdAt");
  o["demo"] = u.get("demo").boolean(false);
  o["stats"] = u.get("stats");
  return o;
}

std::string hashPassword(const std::string& password, const std::string& salt) {
  return crypto::toHex(crypto::pbkdf2Sha256(password, salt, kPbkdf2Iterations));
}

std::string sessionCookie(const std::string& token, long long maxAgeSec) {
  return "sl_session=" + token + "; Path=/; HttpOnly; SameSite=Lax; Max-Age=" + std::to_string(maxAgeSec);
}

// Creates a session for the user (store lock must be held) and sets the cookie.
void startSession(Store& store, const std::string& userId, http::Response& res) {
  std::string token = crypto::randomHex(32);
  Value s = Value::object();
  s["userId"] = userId;
  s["expires"] = nowMs() + kSessionTtlMs;
  store.sessions[crypto::toHex(crypto::sha256(token))] = s;
  // Drop expired sessions while we're here.
  Value fresh = Value::object();
  for (const auto& m : store.sessions.members()) {
    if (m.second.get("expires").ll() > nowMs()) fresh[m.first] = m.second;
  }
  store.sessions = fresh;
  store.saveSessions();
  res.headers.emplace_back("Set-Cookie", sessionCookie(token, kSessionTtlMs / 1000));
}

// Returns the logged-in user (store lock must be held) or nullptr.
Value* currentUser(Store& store, const http::Request& req) {
  std::string token = req.cookie("sl_session");
  if (token.empty()) return nullptr;
  const Value& s = store.sessions.get(crypto::toHex(crypto::sha256(token)));
  if (!s.isObject() || s.get("expires").ll() < nowMs()) return nullptr;
  return store.userById(s.get("userId").str());
}

Value makeScenario(const std::string& owner, const std::string& name, const std::string& description,
                   const std::vector<sched::Process>& procs, const sched::Config& cfg) {
  Value sc = Value::object();
  sc["id"] = crypto::randomHex(8);
  sc["ownerId"] = owner;
  sc["name"] = name;
  sc["description"] = description;
  sc["processes"] = processesJson(procs);
  sc["config"] = configJson(cfg);
  sc["starred"] = false;
  sc["createdAt"] = nowMs();
  sc["updatedAt"] = nowMs();
  return sc;
}

void seedDemoScenarios(Store& store, const std::string& owner) {
  using P = sched::Process;
  long long t = nowMs();
  auto add = [&](const std::string& name, const std::string& desc, std::vector<P> procs, sched::Config cfg,
                 bool starred) {
    Value sc = makeScenario(owner, name, desc, procs, cfg);
    sc["starred"] = starred;
    sc["createdAt"] = t;
    sc["updatedAt"] = t;
    t -= 1000LL * 60 * 47;  // stagger timestamps so the list has some history
    store.scenarios.push(sc);
  };
  sched::Config c;
  c.algo = sched::Algo::FCFS;
  add("Convoy effect", "One long CPU-bound job arrives first and every short job queues up behind it.",
      {{"P1", 0, 18, 2}, {"P2", 1, 3, 1}, {"P3", 2, 2, 3}, {"P4", 3, 4, 2}, {"P5", 4, 1, 4}}, c, true);
  c = sched::Config{};
  c.algo = sched::Algo::RR;
  c.quantum = 2;
  add("Lab exam — Round Robin", "Classic exam question: five processes, time quantum 2.",
      {{"P1", 0, 5, 3}, {"P2", 1, 3, 1}, {"P3", 2, 1, 4}, {"P4", 3, 2, 2}, {"P5", 4, 3, 5}}, c, false);
  c = sched::Config{};
  c.algo = sched::Algo::PriorityP;
  add("Priority starvation", "A low-priority job keeps getting pushed back by a stream of urgent ones. Try enabling aging.",
      {{"P1", 0, 8, 7}, {"P2", 1, 3, 1}, {"P3", 3, 3, 2}, {"P4", 5, 3, 1}, {"P5", 7, 3, 2}, {"P6", 9, 3, 1}}, c, true);
  c = sched::Config{};
  c.algo = sched::Algo::MLFQ;
  c.mlfqQuanta = {2, 4, 0};
  add("Interactive vs batch", "Short interactive bursts mixed with long batch jobs — MLFQ keeps the short ones snappy.",
      {{"B1", 0, 14, 3}, {"I1", 1, 2, 1}, {"I2", 3, 1, 1}, {"B2", 4, 10, 3}, {"I3", 6, 2, 1}, {"I4", 10, 1, 1}}, c,
      false);
  store.saveScenarios();
}

void bumpStats(Value& user, const char* counter, const std::function<void(Value&)>& extra = nullptr) {
  Value& stats = user["stats"];
  if (!stats.isObject()) stats = newStats();
  stats[counter] = stats.get(counter).ll(0) + 1;
  if (extra) extra(stats);
}

Value scenarioPublic(const Value& sc) {
  Value o = sc;
  o.erase("ownerId");
  return o;
}

// ───────────────────────── logging ─────────────────────────

void logRequest(const http::Request& req, int status, double ms) {
  const char* color = status < 300 ? "\033[32m" : status < 500 ? "\033[33m" : "\033[31m";
  std::printf("  \033[2m%s\033[0m %-6s %-28s %s%d\033[0m \033[2m%.1f ms\033[0m\n",
              "›", req.method.c_str(), req.path.c_str(), color, status, ms);
  std::fflush(stdout);
}

}  // namespace

int main(int argc, char** argv) {
  signal(SIGPIPE, SIG_IGN);

  int port = 8080;
  std::string host = "127.0.0.1";
  std::string webDir, dataDir;
  if (const char* p = std::getenv("PORT")) port = std::atoi(p);
  for (int i = 1; i < argc; ++i) {
    std::string a = argv[i];
    auto next = [&]() -> std::string { return i + 1 < argc ? argv[++i] : ""; };
    if (a == "--port" || a == "-p") port = std::atoi(next().c_str());
    else if (a == "--host") host = next();
    else if (a == "--web") webDir = next();
    else if (a == "--data") dataDir = next();
    else if (a == "--help" || a == "-h") {
      std::cout << "Usage: schedlab [--port 8080] [--host 127.0.0.1] [--web DIR] [--data DIR]\n";
      return 0;
    }
  }

  if (webDir.empty()) {
    for (const std::string& c : {std::string("web"), exeDir() + "/../web", exeDir() + "/web"}) {
      if (fileExists(c + "/index.html")) { webDir = c; break; }
    }
  }
  if (webDir.empty()) {
    std::cerr << "Could not find the web/ directory. Run from the project folder or pass --web DIR.\n";
    return 1;
  }
  if (dataDir.empty()) dataDir = webDir + "/../data";

  Store store(dataDir);
  store.load();

  http::Server server;
  server.setStaticRoot(webDir);

  // Wraps a handler with timing + logging.
  auto api = [&](const std::string& method, const std::string& path, http::Handler h) {
    server.route(method, path, [h](const http::Request& req, http::Response& res) {
      auto a = std::chrono::steady_clock::now();
      h(req, res);
      auto b = std::chrono::steady_clock::now();
      logRequest(req, res.status, std::chrono::duration<double, std::milli>(b - a).count());
    });
  };

  // Wraps a handler that requires a logged-in user. The store lock is NOT held
  // while the handler runs; it receives the user id.
  auto authed = [&](const std::string& method, const std::string& path,
                    std::function<void(const http::Request&, http::Response&, const std::string&)> h) {
    api(method, path, [&store, h](const http::Request& req, http::Response& res) {
      std::string uid;
      {
        std::lock_guard<std::mutex> lock(store.mu);
        Value* u = currentUser(store, req);
        if (u) uid = u->get("id").str();
      }
      if (uid.empty()) { res.error(401, "Please sign in to continue."); return; }
      h(req, res, uid);
    });
  };

  // ── auth ──
  api("POST", "/api/auth/signup", [&](const http::Request& req, http::Response& res) {
    Value body = Value::parse(req.body);
    std::string name = trim(body.get("name").str());
    std::string email = lower(trim(body.get("email").str()));
    std::string password = body.get("password").str();
    if (name.empty() || name.size() > 40) return res.error(422, "Please enter your name (up to 40 characters).");
    auto at = email.find('@');
    if (at == std::string::npos || at == 0 || email.find('.', at) == std::string::npos || email.size() > 120)
      return res.error(422, "That email address doesn't look right.");
    if (password.size() < 6) return res.error(422, "Password must be at least 6 characters.");
    std::string salt = crypto::randomHex(16);
    std::string hash = hashPassword(password, salt);
    std::lock_guard<std::mutex> lock(store.mu);
    if (store.userByEmail(email)) return res.error(409, "An account with this email already exists.");
    Value u = Value::object();
    u["id"] = crypto::randomHex(8);
    u["name"] = name;
    u["email"] = email;
    u["salt"] = salt;
    u["hash"] = hash;
    u["createdAt"] = nowMs();
    u["stats"] = newStats();
    store.users.push(u);
    store.saveUsers();
    startSession(store, u.get("id").str(), res);
    Value out = Value::object();
    out["user"] = publicUser(u);
    res.json(out, 201);
  });

  api("POST", "/api/auth/login", [&](const http::Request& req, http::Response& res) {
    Value body = Value::parse(req.body);
    std::string email = lower(trim(body.get("email").str()));
    std::string password = body.get("password").str();
    Value user;
    {
      std::lock_guard<std::mutex> lock(store.mu);
      if (Value* u = store.userByEmail(email)) user = *u;
    }
    // Hash even for unknown users so response time doesn't reveal which emails exist.
    std::string salt = user.isObject() ? user.get("salt").str() : std::string(32, '0');
    std::string hash = hashPassword(password, salt);
    if (!user.isObject() || user.get("demo").boolean(false) ||
        !crypto::constantTimeEquals(hash, user.get("hash").str())) {
      return res.error(401, "Incorrect email or password.");
    }
    std::lock_guard<std::mutex> lock(store.mu);
    startSession(store, user.get("id").str(), res);
    Value out = Value::object();
    out["user"] = publicUser(user);
    res.json(out);
  });

  api("POST", "/api/auth/demo", [&](const http::Request&, http::Response& res) {
    std::lock_guard<std::mutex> lock(store.mu);
    Value* u = store.userByEmail(kDemoEmail);
    if (!u) {
      Value d = Value::object();
      d["id"] = crypto::randomHex(8);
      d["name"] = "Demo Student";
      d["email"] = kDemoEmail;
      d["salt"] = crypto::randomHex(16);
      d["hash"] = crypto::randomHex(32);  // unusable password: demo signs in via this endpoint only
      d["demo"] = true;
      d["createdAt"] = nowMs();
      d["stats"] = newStats();
      store.users.push(d);
      store.saveUsers();
      seedDemoScenarios(store, d.get("id").str());
      u = store.userByEmail(kDemoEmail);
    }
    startSession(store, u->get("id").str(), res);
    Value out = Value::object();
    out["user"] = publicUser(*u);
    res.json(out);
  });

  api("POST", "/api/auth/logout", [&](const http::Request& req, http::Response& res) {
    std::lock_guard<std::mutex> lock(store.mu);
    std::string token = req.cookie("sl_session");
    if (!token.empty()) {
      store.sessions.erase(crypto::toHex(crypto::sha256(token)));
      store.saveSessions();
    }
    res.headers.emplace_back("Set-Cookie", sessionCookie("", 0));
    res.json(Value::object());
  });

  api("GET", "/api/me", [&](const http::Request& req, http::Response& res) {
    std::lock_guard<std::mutex> lock(store.mu);
    Value* u = currentUser(store, req);
    Value out = Value::object();
    out["user"] = u ? publicUser(*u) : Value();  // null when signed out (not an error)
    res.json(out);
  });

  authed("PATCH", "/api/me", [&](const http::Request& req, http::Response& res, const std::string& uid) {
    Value body = Value::parse(req.body);
    std::string name = trim(body.get("name").str());
    if (name.empty() || name.size() > 40) return res.error(422, "Please enter a name (up to 40 characters).");
    std::lock_guard<std::mutex> lock(store.mu);
    Value* u = store.userById(uid);
    (*u)["name"] = name;
    store.saveUsers();
    Value out = Value::object();
    out["user"] = publicUser(*u);
    res.json(out);
  });

  // ── simulation ──
  authed("POST", "/api/simulate", [&](const http::Request& req, http::Response& res, const std::string& uid) {
    Value body = Value::parse(req.body);
    std::vector<sched::Process> procs;
    sched::Config cfg;
    std::string err;
    if (!parseWorkload(body, procs, cfg, err)) return res.error(422, err);
    double us = 0;
    sched::Result r = timedSimulate(procs, cfg, us);
    res.json(resultJson(procs, cfg, r, true, us));

    std::lock_guard<std::mutex> lock(store.mu);
    if (Value* u = store.userById(uid)) {
      bumpStats(*u, "runs", [&](Value& s) {
        Value& algos = s["algos"];
        const char* key = sched::algoKey(cfg.algo);
        algos[key] = algos.get(key).ll(0) + 1;
        Value last = Value::object();
        last["algorithm"] = key;
        last["avgWaiting"] = r.avgWaiting;
        last["avgTurnaround"] = r.avgTurnaround;
        last["processes"] = static_cast<int>(procs.size());
        last["at"] = nowMs();
        s["lastRun"] = last;
      });
      store.saveUsers();
    }
  });

  authed("POST", "/api/compare", [&](const http::Request& req, http::Response& res, const std::string& uid) {
    Value body = Value::parse(req.body);
    std::vector<sched::Process> procs;
    sched::Config cfg;
    std::string err;
    if (!parseWorkload(body, procs, cfg, err)) return res.error(422, err);
    Value results = Value::array();
    std::string best;
    double bestWait = 1e18, totalUs = 0;
    for (sched::Algo a : sched::kAllAlgos) {
      sched::Config c = cfg;
      c.algo = a;
      if (!sched::validate(procs, c).empty()) continue;
      double us = 0;
      sched::Result r = timedSimulate(procs, c, us);
      totalUs += us;
      if (r.avgWaiting < bestWait - 1e-9) { bestWait = r.avgWaiting; best = sched::algoKey(a); }
      results.push(resultJson(procs, c, r, false, us));
    }
    Value out = Value::object();
    out["results"] = results;
    out["best"] = best;
    out["computeUs"] = totalUs;
    res.json(out);

    std::lock_guard<std::mutex> lock(store.mu);
    if (Value* u = store.userById(uid)) {
      bumpStats(*u, "compares", [&](Value& s) {
        Value last = Value::object();
        last["best"] = best;
        last["avgWaiting"] = bestWait;
        last["at"] = nowMs();
        s["lastCompare"] = last;
      });
      store.saveUsers();
    }
  });

  api("GET", "/api/system", [&](const http::Request&, http::Response& res) { res.json(realmode::systemInfo()); });

  authed("POST", "/api/real", [&](const http::Request& req, http::Response& res, const std::string& uid) {
    Value body = Value::parse(req.body);
    std::vector<sched::Process> procs;
    sched::Config cfg;
    std::string err;
    if (!parseWorkload(body, procs, cfg, err)) return res.error(422, err);
    int unitMs = body.get("unitMs").integer(20);
    std::string mode = body.get("mode").str("enforce");
    err = realmode::validate(procs, unitMs);
    if (!err.empty()) return res.error(422, err);

    double us = 0;
    sched::Result plan = timedSimulate(procs, cfg, us);
    realmode::Output o = mode == "native" ? realmode::runNative(procs, unitMs)
                                          : realmode::runEnforced(procs, plan, unitMs);
    if (!o.error.empty() && o.procs.empty()) return res.error(500, o.error);

    Value out = Value::object();
    out["mode"] = o.mode;
    out["unitMs"] = o.unitMs;
    out["cpu"] = o.cpu;
    out["wallMs"] = o.wallMs;
    out["childrenUserMs"] = o.childrenUserMs;
    out["childrenSysMs"] = o.childrenSysMs;
    out["signalsSent"] = o.signalsSent;
    out["samples"] = o.samples;
    out["parentPid"] = static_cast<int>(getpid());
    if (!o.error.empty()) out["warning"] = o.error;
    Value ps = Value::array();
    for (size_t i = 0; i < o.procs.size(); ++i) {
      const auto& p = o.procs[i];
      Value v = Value::object();
      v["id"] = procs[i].id;
      v["pid"] = p.pid;
      v["arrivalMs"] = p.arrivalMs;
      v["plannedCpuMs"] = p.plannedCpuMs;
      v["userMs"] = p.userMs;
      v["sysMs"] = p.sysMs;
      v["voluntarySwitches"] = p.voluntarySwitches;
      v["involuntarySwitches"] = p.involuntarySwitches;
      v["maxRssKb"] = p.maxRssKb;
      v["minorFaults"] = p.minorFaults;
      v["firstRunMs"] = p.firstRunMs;
      v["completionMs"] = p.completionMs;
      v["plannedCompletionMs"] = static_cast<double>(plan.stats[i].completion) * unitMs;
      v["plannedFirstRunMs"] = static_cast<double>(plan.stats[i].firstRun) * unitMs;
      ps.push(v);
    }
    out["processes"] = ps;
    Value sl = Value::array();
    for (const auto& s : o.slices) {
      Value v = Value::object();
      v["p"] = s.proc;
      v["s"] = s.startMs;
      v["e"] = s.endMs;
      if (s.overrun) v["overrun"] = true;
      sl.push(v);
    }
    out["slices"] = sl;
    out["plan"] = resultJson(procs, cfg, plan, false, us);
    out["system"] = realmode::systemInfo();
    res.json(out);

    std::lock_guard<std::mutex> lock(store.mu);
    if (Value* u = store.userById(uid)) {
      bumpStats(*u, "realRuns");
      store.saveUsers();
    }
  });

  // ── scenarios ──
  authed("GET", "/api/scenarios", [&](const http::Request&, http::Response& res, const std::string& uid) {
    std::lock_guard<std::mutex> lock(store.mu);
    std::vector<Value> mine;
    for (const auto& sc : store.scenarios.items()) {
      if (sc.get("ownerId").str() == uid) mine.push_back(scenarioPublic(sc));
    }
    std::sort(mine.begin(), mine.end(), [](const Value& a, const Value& b) {
      return a.get("updatedAt").ll() > b.get("updatedAt").ll();
    });
    Value out = Value::object();
    Value arr = Value::array();
    for (auto& v : mine) arr.push(v);
    out["scenarios"] = arr;
    res.json(out);
  });

  auto readScenarioBody = [](const Value& body, std::string& name, std::string& desc,
                             std::vector<sched::Process>& procs, sched::Config& cfg, std::string& err) {
    name = trim(body.get("name").str());
    desc = trim(body.get("description").str());
    if (name.empty() || name.size() > 60) { err = "Scenario name must be 1–60 characters."; return false; }
    if (desc.size() > 280) { err = "Description must be at most 280 characters."; return false; }
    return parseWorkload(body, procs, cfg, err);
  };

  authed("POST", "/api/scenarios", [&](const http::Request& req, http::Response& res, const std::string& uid) {
    Value body = Value::parse(req.body);
    std::string name, desc, err;
    std::vector<sched::Process> procs;
    sched::Config cfg;
    if (!readScenarioBody(body, name, desc, procs, cfg, err)) return res.error(422, err);
    Value sc = makeScenario(uid, name, desc, procs, cfg);
    sc["starred"] = body.get("starred").boolean(false);
    std::lock_guard<std::mutex> lock(store.mu);
    int count = 0;
    for (const auto& s : store.scenarios.items()) count += s.get("ownerId").str() == uid;
    if (count >= 200) return res.error(409, "You have reached the limit of 200 saved scenarios.");
    store.scenarios.push(sc);
    store.saveScenarios();
    Value out = Value::object();
    out["scenario"] = scenarioPublic(sc);
    res.json(out, 201);
  });

  authed("PUT", "/api/scenarios/:id", [&](const http::Request& req, http::Response& res, const std::string& uid) {
    Value body = Value::parse(req.body);
    std::lock_guard<std::mutex> lock(store.mu);
    for (auto& sc : store.scenarios.items()) {
      if (sc.get("id").str() != req.params[0] || sc.get("ownerId").str() != uid) continue;
      if (body.has("processes") || body.has("name")) {
        Value merged = body;
        if (!merged.has("name")) merged["name"] = sc.get("name");
        if (!merged.has("description")) merged["description"] = sc.get("description");
        if (!merged.has("processes")) merged["processes"] = sc.get("processes");
        if (!merged.has("config")) merged["config"] = sc.get("config");
        std::string name, desc, err;
        std::vector<sched::Process> procs;
        sched::Config cfg;
        if (!readScenarioBody(merged, name, desc, procs, cfg, err)) return res.error(422, err);
        sc["name"] = name;
        sc["description"] = desc;
        sc["processes"] = processesJson(procs);
        sc["config"] = configJson(cfg);
        sc["updatedAt"] = nowMs();
      }
      if (body.get("starred").isBool()) sc["starred"] = body.get("starred").boolean();
      store.saveScenarios();
      Value out = Value::object();
      out["scenario"] = scenarioPublic(sc);
      return res.json(out);
    }
    res.error(404, "Scenario not found.");
  });

  authed("DELETE", "/api/scenarios/:id", [&](const http::Request& req, http::Response& res, const std::string& uid) {
    std::lock_guard<std::mutex> lock(store.mu);
    auto& list = store.scenarios.items();
    for (auto it = list.begin(); it != list.end(); ++it) {
      if (it->get("id").str() == req.params[0] && it->get("ownerId").str() == uid) {
        list.erase(it);
        store.saveScenarios();
        return res.json(Value::object());
      }
    }
    res.error(404, "Scenario not found.");
  });

  std::string err;
  if (!server.listen(host, port, &err)) {
    std::cerr << "Could not listen on " << host << ":" << port << " — " << err << "\n";
    return 1;
  }

  std::printf("\n  \033[1mSchedLab\033[0m \033[2m· CPU scheduling simulator\033[0m\n\n");
  std::printf("  \033[32m➜\033[0m  Open      \033[1;36mhttp://%s:%d\033[0m\n", host == "0.0.0.0" ? "localhost" : host.c_str(), port);
  std::printf("  \033[2m➜  Web UI    %s\n  ➜  Data      %s\033[0m\n\n", webDir.c_str(), dataDir.c_str());
  std::fflush(stdout);
  server.run();
}
