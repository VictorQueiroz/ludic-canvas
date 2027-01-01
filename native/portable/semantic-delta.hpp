#pragma once
#include "../engine/wire.hpp"
#include <span>
#include <stdexcept>

namespace lc {
template <class Apply> void readSemanticDelta(std::span<const std::uint8_t> bytes, Apply apply) {
  using namespace wire;
  auto require = [](bool valid) {
    if (!valid)
      throw std::runtime_error("Invalid semantic delta");
  };
  require(bytes.size() >= Batch::size && Batch::version(bytes.data()) == semanticVersion &&
          Batch::bytes(bytes.data()) == bytes.size());
  const auto count = Batch::count(bytes.data());
  bytes = bytes.subspan(Batch::size);
  for (unsigned i = 0; i < count; ++i) {
    require(bytes.size() >= Record::size);
    const auto *p = bytes.data();
    const auto length = Record::bytes(p), kind = Record::kind(p), key = Record::key(p);
    const auto node = Record::id(p), value = Record::value(p);
    require(node && length >= Record::size && length <= bytes.size());
    const auto payload = bytes.subspan(Record::size, length - Record::size);
    if (kind == Kind::Update) {
      require(validSemanticValue(key, value) && ((value == Value::Clear && payload.empty()) ||
                      (value == Value::Number && payload.size() == 8) ||
                      (value == Value::Boolean && payload.size() == 1 && payload.front() <= 1) ||
                      (value == Value::String && payload.size() % 2 == 0)));
    } else {
      require(payload.empty() && !value &&
              (kind == Kind::Insert ||
               (!key && (kind == Kind::Remove || (kind == Kind::SemanticReset && i == 0)))));
    }
    apply(kind, node, key, value, payload);
    bytes = bytes.subspan(length);
  }
  require(bytes.empty());
}
} // namespace lc
