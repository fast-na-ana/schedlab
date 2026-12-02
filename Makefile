CXX      ?= g++
CXXFLAGS ?= -std=c++17 -O2 -Wall -Wextra -pthread

SRC  := src/main.cpp src/http.cpp src/scheduler.cpp src/realmode.cpp src/store.cpp src/crypto.cpp
OBJ  := $(SRC:src/%.cpp=build/%.o)
HDRS := $(wildcard src/*.hpp)

.PHONY: all run test clean

all: build/schedlab

build/schedlab: $(OBJ)
	$(CXX) $(CXXFLAGS) -o $@ $^

build/%.o: src/%.cpp $(HDRS) | build
	$(CXX) $(CXXFLAGS) -c -o $@ $<

build:
	mkdir -p build

run: build/schedlab
	./build/schedlab

test: build/test_scheduler
	./build/test_scheduler

build/test_scheduler: tests/test_scheduler.cpp build/scheduler.o $(HDRS) | build
	$(CXX) $(CXXFLAGS) -Isrc -o $@ tests/test_scheduler.cpp build/scheduler.o


clean:
	rm -rf build dist
