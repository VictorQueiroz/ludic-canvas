#include "text.hpp"

// Defines the ids that the headers after it declare. No library has those of oleacc.h, which uiautomation.h includes.
#include <initguid.h>

#include "access.hpp"

#include <oleacc.h>
#include <wrl/client.h>

#include <algorithm>
#include <array>
#include <atomic>
#include <bit>
#include <optional>

namespace lc::desktop {
namespace {
using Link = std::shared_ptr<AccessHost *>;

CONTROLTYPEID typeOf(const std::string &role) {
  static const std::map<std::string, CONTROLTYPEID, std::less<>> types{
      {"text", UIA_TextControlTypeId},       {"link", UIA_HyperlinkControlTypeId},
      {"heading", UIA_TextControlTypeId},    {"button", UIA_ButtonControlTypeId},
      {"switch", UIA_CheckBoxControlTypeId}, {"checkbox", UIA_CheckBoxControlTypeId},
      {"slider", UIA_SliderControlTypeId},   {"tab", UIA_TabItemControlTypeId},
      {"tablist", UIA_TabControlTypeId},     {"listbox", UIA_ListControlTypeId},
      {"option", UIA_ListItemControlTypeId}, {"list", UIA_ListControlTypeId},
      {"listitem", UIA_ListItemControlTypeId}, {"img", UIA_ImageControlTypeId},
  };
  const auto found = types.find(role);
  return found == types.end() ? UIA_GroupControlTypeId : found->second;
}

bool shown(const Node &node) { return !node.editor() && !node.flag(tag::hidden); }

const Node *nodeOf(const Nodes &nodes, std::uint32_t key) {
  const auto found = std::ranges::find(nodes, key, &Node::key);
  return found == nodes.end() || !shown(*found) ? nullptr : &*found;
}

/** Whether the node shows there. The part that a scrolled list cuts off does not. */
bool covers(const Node &node, double x, double y) {
  const auto within = [&](std::uint32_t left, std::uint32_t top, std::uint32_t width, std::uint32_t height) {
    return x >= node.number(left) && x < node.number(left) + node.number(width) && y >= node.number(top) &&
           y < node.number(top) + node.number(height);
  };
  return shown(node) && within(tag::x, tag::y, tag::width, tag::height) &&
         (!node.has(tag::clipX) || within(tag::clipX, tag::clipY, tag::clipW, tag::clipH));
}

/** Zero for the window. */
std::uint32_t parentOf(const Nodes &nodes, const Node &node) {
  const auto parent = node.parent();
  return parent != node.key() && nodeOf(nodes, parent) != nullptr ? parent : 0;
}

void put(VARIANT &variant, const std::string &text) {
  const auto value = wide(text);
  variant.vt = VT_BSTR;
  variant.bstrVal = SysAllocStringLen(value.data(), static_cast<UINT>(value.size()));
}
void put(VARIANT &variant, bool value) {
  variant.vt = VT_BOOL;
  variant.boolVal = value ? VARIANT_TRUE : VARIANT_FALSE;
}
void put(VARIANT &variant, int value) {
  variant.vt = VT_I4;
  variant.lVal = value;
}
void put(VARIANT &variant, double value) {
  variant.vt = VT_R8;
  variant.dblVal = value;
}

/** One node, or the window itself with the key zero. It counts its references, as COM wants it. */
class Provider final : public IRawElementProviderSimple,
                       public IRawElementProviderFragment,
                       public IRawElementProviderFragmentRoot,
                       public IInvokeProvider,
                       public IToggleProvider,
                       public IRangeValueProvider,
                       public ISelectionItemProvider {
public:
  Provider(Link link, std::uint32_t key) : link_(std::move(link)), key_(key) {}
  Provider(const Provider &) = delete;
  Provider &operator=(const Provider &) = delete;

  ULONG STDMETHODCALLTYPE AddRef() override { return ++count_; }
  ULONG STDMETHODCALLTYPE Release() override {
    const auto left = --count_;
    if (left == 0)
      delete this;
    return left;
  }
  HRESULT STDMETHODCALLTYPE QueryInterface(REFIID wanted, void **result) override {
    if (wanted == IID_IUnknown || wanted == IID_IRawElementProviderSimple)
      *result = static_cast<IRawElementProviderSimple *>(this);
    else if (wanted == IID_IRawElementProviderFragment)
      *result = static_cast<IRawElementProviderFragment *>(this);
    else if (wanted == IID_IRawElementProviderFragmentRoot && key_ == 0)
      *result = static_cast<IRawElementProviderFragmentRoot *>(this);
    else if (wanted == IID_IInvokeProvider)
      *result = static_cast<IInvokeProvider *>(this);
    else if (wanted == IID_IToggleProvider)
      *result = static_cast<IToggleProvider *>(this);
    else if (wanted == IID_IRangeValueProvider)
      *result = static_cast<IRangeValueProvider *>(this);
    else if (wanted == IID_ISelectionItemProvider)
      *result = static_cast<ISelectionItemProvider *>(this);
    else {
      *result = nullptr;
      return E_NOINTERFACE;
    }
    AddRef();
    return S_OK;
  }

  // IRawElementProviderSimple
  HRESULT STDMETHODCALLTYPE get_ProviderOptions(ProviderOptions *result) override {
    // The calls come on the window's thread.
    *result = std::bit_cast<ProviderOptions>(unsigned{ProviderOptions_ServerSideProvider} | unsigned{ProviderOptions_UseComThreading});
    return S_OK;
  }
  HRESULT STDMETHODCALLTYPE GetPatternProvider(PATTERNID pattern, IUnknown **result) override {
    *result = nullptr;
    return with([&](AccessHost &, const Node &node) {
      const auto type = typeOf(node.text(tag::role));
      const bool toggles = type == UIA_CheckBoxControlTypeId;
      if (pattern == UIA_InvokePatternId && (type == UIA_ButtonControlTypeId || type == UIA_HyperlinkControlTypeId))
        *result = static_cast<IInvokeProvider *>(this);
      else if (pattern == UIA_TogglePatternId && toggles)
        *result = static_cast<IToggleProvider *>(this);
      else if (pattern == UIA_RangeValuePatternId && node.has(tag::valueNow))
        *result = static_cast<IRangeValueProvider *>(this);
      else if (pattern == UIA_SelectionItemPatternId &&
               (type == UIA_TabItemControlTypeId || node.text(tag::role) == "option"))
        *result = static_cast<ISelectionItemProvider *>(this);
      if (*result != nullptr)
        AddRef();
      return S_OK;
    });
  }
  HRESULT STDMETHODCALLTYPE GetPropertyValue(PROPERTYID property, VARIANT *result) override {
    VariantInit(result);
    if (key_ == 0)
      // Windows knows the window's own properties.
      return *link_ == nullptr ? static_cast<HRESULT>(UIA_E_ELEMENTNOTAVAILABLE) : S_OK;
    return with([&](AccessHost &host, const Node &node) {
      const auto type = typeOf(node.text(tag::role));
      const bool takesFocus = type == UIA_ButtonControlTypeId || type == UIA_HyperlinkControlTypeId ||
                              type == UIA_CheckBoxControlTypeId || type == UIA_SliderControlTypeId ||
                              type == UIA_TabItemControlTypeId;
      if (property == UIA_NamePropertyId)
        put(*result, node.text(tag::label));
      else if (property == UIA_ControlTypePropertyId)
        put(*result, static_cast<int>(type));
      else if (property == UIA_IsEnabledPropertyId)
        put(*result, !node.flag(tag::disabled));
      else if (property == UIA_IsControlElementPropertyId || property == UIA_IsContentElementPropertyId ||
               (property == UIA_IsDialogPropertyId && node.text(tag::role) == "dialog"))
        put(*result, true);
      else if (property == UIA_IsKeyboardFocusablePropertyId)
        put(*result, takesFocus && !node.flag(tag::disabled));
      else if (property == UIA_HasKeyboardFocusPropertyId)
        put(*result, host.accessFocus() == key_ && GetForegroundWindow() == host.handle());
      else if (property == UIA_ItemStatusPropertyId && node.has(tag::valueText))
        put(*result, node.text(tag::valueText));
      else if (property == UIA_HeadingLevelPropertyId && node.text(tag::role) == "heading")
        put(*result, static_cast<int>(HeadingLevel_None) +
                         static_cast<int>(std::clamp(node.number(tag::level, 1), 1.0, 9.0)));
      return S_OK;
    });
  }
  HRESULT STDMETHODCALLTYPE get_HostRawElementProvider(IRawElementProviderSimple **result) override {
    *result = nullptr;
    if (key_ != 0)
      return S_OK;
    return *link_ == nullptr ? static_cast<HRESULT>(UIA_E_ELEMENTNOTAVAILABLE)
                             : UiaHostProviderFromHwnd((*link_)->handle(), result);
  }

  // IRawElementProviderFragment
  HRESULT STDMETHODCALLTYPE Navigate(NavigateDirection direction, IRawElementProviderFragment **result) override {
    *result = nullptr;
    auto *const host = *link_;
    if (host == nullptr)
      return static_cast<HRESULT>(UIA_E_ELEMENTNOTAVAILABLE);
    const auto &nodes = host->accessNodes();
    const auto *const self = nodeOf(nodes, key_);
    if (key_ != 0 && self == nullptr)
      return static_cast<HRESULT>(UIA_E_ELEMENTNOTAVAILABLE);
    const auto children = [&](std::uint32_t parent) {
      std::vector<std::uint32_t> keys;
      for (const auto &node : nodes)
        if (shown(node) && parentOf(nodes, node) == parent)
          keys.push_back(node.key());
      return keys;
    };
    std::optional<std::uint32_t> target;
    if (direction == NavigateDirection_FirstChild || direction == NavigateDirection_LastChild) {
      if (const auto keys = children(key_); !keys.empty())
        target = direction == NavigateDirection_FirstChild ? keys.front() : keys.back();
    } else if (self != nullptr && direction == NavigateDirection_Parent) {
      target = parentOf(nodes, *self);
    } else if (self != nullptr) {
      const auto keys = children(parentOf(nodes, *self));
      const auto at = std::ranges::find(keys, key_);
      if (direction == NavigateDirection_NextSibling && std::next(at) != keys.end())
        target = *std::next(at);
      else if (direction == NavigateDirection_PreviousSibling && at != keys.begin())
        target = *std::prev(at);
    }
    if (target)
      *result = new Provider(link_, *target);
    return S_OK;
  }
  HRESULT STDMETHODCALLTYPE GetRuntimeId(SAFEARRAY **result) override {
    *result = nullptr;
    if (key_ == 0)
      return S_OK;
    const std::array<int, 2> id{UiaAppendRuntimeId, static_cast<int>(key_)};
    *result = SafeArrayCreateVector(VT_I4, 0, static_cast<ULONG>(id.size()));
    if (*result == nullptr)
      return E_OUTOFMEMORY;
    LONG at = 0;
    for (int part : id) {
      SafeArrayPutElement(*result, &at, &part);
      at++;
    }
    return S_OK;
  }
  HRESULT STDMETHODCALLTYPE get_BoundingRectangle(UiaRect *result) override {
    *result = {};
    if (key_ == 0)
      return S_OK;
    return with([&](AccessHost &host, const Node &node) {
      POINT origin{};
      ClientToScreen(host.handle(), &origin);
      const double scale = host.accessScale();
      *result = {origin.x + (node.number(tag::x) * scale), origin.y + (node.number(tag::y) * scale),
                 node.number(tag::width) * scale, node.number(tag::height) * scale};
      return S_OK;
    });
  }
  HRESULT STDMETHODCALLTYPE GetEmbeddedFragmentRoots(SAFEARRAY **result) override {
    *result = nullptr;
    return S_OK;
  }
  HRESULT STDMETHODCALLTYPE SetFocus() override {
    return with([&](AccessHost &host, const Node &node) {
      if (node.flag(tag::disabled))
        return static_cast<HRESULT>(UIA_E_ELEMENTNOTENABLED);
      host.accessSelect(key_);
      return S_OK;
    });
  }
  HRESULT STDMETHODCALLTYPE get_FragmentRoot(IRawElementProviderFragmentRoot **result) override {
    *result = nullptr;
    if (*link_ == nullptr)
      return static_cast<HRESULT>(UIA_E_ELEMENTNOTAVAILABLE);
    *result = new Provider(link_, 0);
    return S_OK;
  }

  // IRawElementProviderFragmentRoot
  HRESULT STDMETHODCALLTYPE ElementProviderFromPoint(double x, double y,
                                                     IRawElementProviderFragment **result) override {
    *result = nullptr;
    auto *const host = *link_;
    if (host == nullptr)
      return static_cast<HRESULT>(UIA_E_ELEMENTNOTAVAILABLE);
    POINT origin{};
    ClientToScreen(host->handle(), &origin);
    const double left = (x - origin.x) / host->accessScale(), top = (y - origin.y) / host->accessScale();
    std::uint32_t found = 0;
    // The last one is on top.
    for (const auto &node : host->accessNodes())
      if (covers(node, left, top))
        found = node.key();
    *result = new Provider(link_, found);
    return S_OK;
  }
  HRESULT STDMETHODCALLTYPE GetFocus(IRawElementProviderFragment **result) override {
    *result = nullptr;
    auto *const host = *link_;
    if (host == nullptr)
      return static_cast<HRESULT>(UIA_E_ELEMENTNOTAVAILABLE);
    if (nodeOf(host->accessNodes(), host->accessFocus()) != nullptr)
      *result = new Provider(link_, host->accessFocus());
    return S_OK;
  }

  // IInvokeProvider and IToggleProvider
  HRESULT STDMETHODCALLTYPE Invoke() override { return press(); }
  HRESULT STDMETHODCALLTYPE Toggle() override { return press(); }
  HRESULT STDMETHODCALLTYPE get_ToggleState(ToggleState *result) override {
    return with([&](AccessHost &, const Node &node) {
      *result = node.flag(tag::checked) ? ToggleState_On : ToggleState_Off;
      return S_OK;
    });
  }

  // IRangeValueProvider
  HRESULT STDMETHODCALLTYPE SetValue(double value) override {
    return with([&](AccessHost &host, const Node &node) {
      if (node.flag(tag::disabled))
        return static_cast<HRESULT>(UIA_E_ELEMENTNOTENABLED);
      host.accessChange(key_, value);
      return S_OK;
    });
  }
  HRESULT STDMETHODCALLTYPE get_Value(double *result) override { return number(tag::valueNow, result); }
  HRESULT STDMETHODCALLTYPE get_Minimum(double *result) override { return number(tag::valueMin, result); }
  HRESULT STDMETHODCALLTYPE get_Maximum(double *result) override { return number(tag::valueMax, result); }
  HRESULT STDMETHODCALLTYPE get_IsReadOnly(BOOL *result) override {
    return with([&](AccessHost &, const Node &node) {
      *result = typeOf(node.text(tag::role)) != UIA_SliderControlTypeId || node.flag(tag::disabled) ? TRUE : FALSE;
      return S_OK;
    });
  }
  // The application has steps of its own, and does not tell their size.
  HRESULT STDMETHODCALLTYPE get_LargeChange(double *result) override {
    *result = 0;
    return S_OK;
  }
  HRESULT STDMETHODCALLTYPE get_SmallChange(double *result) override {
    *result = 0;
    return S_OK;
  }

  // ISelectionItemProvider
  HRESULT STDMETHODCALLTYPE Select() override { return press(); }
  HRESULT STDMETHODCALLTYPE AddToSelection() override { return static_cast<HRESULT>(UIA_E_INVALIDOPERATION); }
  HRESULT STDMETHODCALLTYPE RemoveFromSelection() override { return static_cast<HRESULT>(UIA_E_INVALIDOPERATION); }
  HRESULT STDMETHODCALLTYPE get_IsSelected(BOOL *result) override {
    return with([&](AccessHost &, const Node &node) {
      *result = node.flag(tag::selected) ? TRUE : FALSE;
      return S_OK;
    });
  }
  HRESULT STDMETHODCALLTYPE get_SelectionContainer(IRawElementProviderSimple **result) override {
    *result = nullptr;
    return with([&](AccessHost &host, const Node &node) {
      if (const auto parent = parentOf(host.accessNodes(), node); parent != 0)
        *result = new Provider(link_, parent);
      return S_OK;
    });
  }

private:
  Link link_;
  std::uint32_t key_;
  std::atomic<ULONG> count_ = 1;

  ~Provider() = default;
  template <class Function> HRESULT with(const Function &function) {
    auto *const host = *link_;
    const auto *const node = host == nullptr ? nullptr : nodeOf(host->accessNodes(), key_);
    if (node == nullptr)
      return key_ == 0 && host != nullptr ? S_OK : static_cast<HRESULT>(UIA_E_ELEMENTNOTAVAILABLE);
    return function(*host, *node);
  }
  HRESULT number(std::uint32_t field, double *result) {
    *result = 0;
    return with([&](AccessHost &, const Node &node) {
      *result = node.number(field);
      return S_OK;
    });
  }
  HRESULT press() {
    return with([&](AccessHost &host, const Node &node) {
      if (node.flag(tag::disabled))
        return static_cast<HRESULT>(UIA_E_ELEMENTNOTENABLED);
      host.accessPress(key_);
      return S_OK;
    });
  }
};

struct Releases {
  void operator()(Provider *provider) const { provider->Release(); }
};
using Held = std::unique_ptr<Provider, Releases>;
Held provide(const Link &link, std::uint32_t key) { return Held(new Provider(link, key)); }

void raise(Provider &provider, PROPERTYID property, VARIANT before, VARIANT after) {
  UiaRaiseAutomationPropertyChangedEvent(&provider, property, before, after);
  VariantClear(&before);
  VariantClear(&after);
}
template <class Value> void raise(Provider &provider, PROPERTYID property, const Value &before, const Value &after) {
  if (before == after)
    return;
  VARIANT from, to;
  VariantInit(&from);
  VariantInit(&to);
  put(from, before);
  put(to, after);
  raise(provider, property, from, to);
}
} // namespace

AccessTree::AccessTree(AccessHost &host) : link_(std::make_shared<AccessHost *>(&host)) {}

AccessTree::~AccessTree() {
  auto *const window = (*link_)->handle();
  *link_ = nullptr;
  // UI Automation lets go of what it holds for the window.
  UiaReturnRawElementProvider(window, 0, 0, nullptr);
}

LRESULT AccessTree::answer(WPARAM wide, LPARAM narrow) {
  return UiaReturnRawElementProvider((*link_)->handle(), wide, narrow, provide(link_, 0).get());
}

void AccessTree::changed() {
  std::map<std::uint32_t, Seen> now;
  const auto &nodes = (*link_)->accessNodes();
  for (const auto &node : nodes)
    if (shown(node))
      now[node.key()] = {.label = node.text(tag::label),
                         .checked = node.flag(tag::checked),
                         .selected = node.flag(tag::selected),
                         .disabled = node.flag(tag::disabled),
                         .value = node.number(tag::valueNow),
                         .parent = parentOf(nodes, node)};
  const auto before = std::exchange(seen_, std::move(now));
  if (before == seen_ || UiaClientsAreListening() == FALSE)
    return;
  const bool same = std::ranges::equal(before, seen_, [](const auto &one, const auto &other) {
    return one.first == other.first && one.second.parent == other.second.parent;
  });
  if (!same)
    UiaRaiseStructureChangedEvent(provide(link_, 0).get(), StructureChangeType_ChildrenInvalidated, nullptr, 0);
  for (const auto &[key, each] : seen_) {
    const auto old = before.find(key);
    if (old == before.end() || old->second == each)
      continue;
    const auto provider = provide(link_, key);
    raise(*provider, UIA_NamePropertyId, old->second.label, each.label);
    raise(*provider, UIA_ToggleToggleStatePropertyId, old->second.checked ? 1 : 0, each.checked ? 1 : 0);
    raise(*provider, UIA_RangeValueValuePropertyId, old->second.value, each.value);
    raise(*provider, UIA_IsEnabledPropertyId, !old->second.disabled, !each.disabled);
    raise(*provider, UIA_SelectionItemIsSelectedPropertyId, old->second.selected, each.selected);
    if (each.selected && !old->second.selected)
      UiaRaiseAutomationEvent(provider.get(), UIA_SelectionItem_ElementSelectedEventId);
  }
}

void AccessTree::focused(std::uint32_t key) {
  if (UiaClientsAreListening() != FALSE && nodeOf((*link_)->accessNodes(), key) != nullptr)
    UiaRaiseAutomationEvent(provide(link_, key).get(), UIA_AutomationFocusChangedEventId);
}

void AccessTree::name(HWND control, const std::string &label) {
  void *made = nullptr;
  if (FAILED(CoCreateInstance(CLSID_AccPropServices, nullptr, CLSCTX_INPROC_SERVER, IID_IAccPropServices, &made)))
    return;
  Microsoft::WRL::ComPtr<IAccPropServices> service;
  service.Attach(static_cast<IAccPropServices *>(made));
  // The first is for UI Automation, and the second for tools that use its predecessor.
  for (const auto &property : {Name_Property_GUID, PROPID_ACC_NAME})
    service->SetHwndPropStr(control, static_cast<DWORD>(OBJID_CLIENT), CHILDID_SELF, property, wide(label).c_str());
}

void AccessTree::announce(const std::string &text) {
  const auto message = wide(text);
  auto *const shownText = SysAllocStringLen(message.data(), static_cast<UINT>(message.size()));
  auto *const name = SysAllocString(L"ludic");
  UiaRaiseNotificationEvent(provide(link_, 0).get(), NotificationKind_Other, NotificationProcessing_All, shownText,
                            name);
  SysFreeString(shownText);
  SysFreeString(name);
}
} // namespace lc::desktop
