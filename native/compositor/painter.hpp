// Draws a scene with OpenGL ES 3 and the shaders the browser renderer uses.
#pragma once

#include "compositor.hpp"
#include "geometry.hpp"
#include "gl.hpp"

#include <array>

namespace lc::compositor {
/** A graphics context and what it draws to. It is current from before the painter is made until the
 * surface is destroyed, all on one thread. */
class Surface {
public:
  Surface() = default;
  Surface(const Surface &) = delete;
  Surface &operator=(const Surface &) = delete;
  virtual ~Surface() = default;
  /** Called before each picture, with its size in pixels. */
  virtual void resize(int width, int height) = 0;
  /** Shows the picture. False if the context is lost. */
  virtual bool present() = 0;
};

/** A glyph's picture in a texture. */
struct Placed {
  const Image *page = nullptr;
  Rect uv;
  /** In whole pixels from the glyph's origin. */
  Rect box;
  bool colored = false;
};
/** Where the pictures of glyphs come from, in the painter's context. */
class Glyphs {
public:
  Glyphs() = default;
  Glyphs(const Glyphs &) = delete;
  Glyphs &operator=(const Glyphs &) = delete;
  virtual ~Glyphs() = default;
  /** Called before each picture. What `find` has returned stays valid until the next one. */
  virtual void begin() = 0;
  /** Null for a glyph that shows nothing. Its origin is `quarter` quarters into a pixel. */
  virtual const Placed *find(const std::shared_ptr<const Font> &font, std::uint16_t glyph, float scale,
                             int quarter, int tone) = 0;
};

class GlPainter final : public Painter {
public:
  /** Null if the shaders do not build. Without `glyphs`, text runs are not drawn. */
  static std::unique_ptr<Painter> create(std::unique_ptr<Surface> surface, const gl::Functions &functions,
                                         std::unique_ptr<Glyphs> glyphs = nullptr);
  GlPainter(const GlPainter &) = delete;
  GlPainter &operator=(const GlPainter &) = delete;
  ~GlPainter() override;
  Image upload(const AddImage &image) override;
  bool draw(const Scene &scene, double now) override;
  bool capture(const Scene &scene, const Capture &capture) override;
  bool sketch(const Scene &scene, double now) override;

  /** Of the last picture. */
  struct Counts {
    unsigned quads = 0, draws = 0, passes = 0;
  };
  [[nodiscard]] const Counts &counts() const { return counts_; }

private:
  using Color = std::array<float, 4>;
  /** One primitive, before its layer's opacity. Everything but the colors is in pixels. */
  struct Shape {
    Transform place;
    /** In the coordinates `place` maps from. */
    Rect box;
    /** Pixels to add around the box for soft edges. */
    float pad = 1;
    Color top{}, bottom{};
    std::array<float, 4> params{}, shape{};
    Rect uv{.left = 0, .top = 0, .right = 1, .bottom = 1};
    /** For an image or a glyph. */
    const Image *texture = nullptr;
    /** The shader's u_light, for an inner glow or a backdrop. */
    Color light{};
  };
  /** A layer drawn on its own texture first: to fade it as one, or to cut it with a soft edge. */
  struct Pass {
    Rect region;
    float alpha = 1;
    bool cut = false;
    Transform place;
    Rect box;
    float radius = 0;
  };
  struct Level {
    Transform place;
    /** The clip of this layer's box, and with the last clip command. */
    Rect inherited, current;
    float alpha = 1;
    std::optional<Pass> pass = std::nullopt;
    /** Holds what follows a clip command in a turned layer. The next one, or the layer's end, closes it. */
    bool turnedClip = false;
  };
  struct Target {
    unsigned framebuffer = 0, texture = 0;
  };
  struct Content {
    Rect bounds;
    unsigned shapes = 0;
    bool backdrop = false;
  };

  std::unique_ptr<Surface> surface_;
  gl::Functions gl_;
  std::unique_ptr<Glyphs> glyphs_;
  unsigned program_ = 0;
  int viewport_ = -1, time_ = -1, lightAt_ = -1;
  std::array<unsigned, 2> buffers_{};
  unsigned blank_ = 0;
  int maximumSize_ = 0;
  int width_ = 0, height_ = 0;
  std::vector<Target> targets_;
  /** Whether anything is drawn on the surface, and on each target. */
  std::vector<bool> painted_;
  /** A copy of what a backdrop blurs, as large as the surface. */
  unsigned snapshot_ = 0;
  std::size_t depth_ = 0;
  bool failed_ = false;

  std::vector<float> vertices_;
  std::size_t quads_ = 0;
  Rect clip_;
  /** What u_light holds, and what the waiting quads need. */
  Color light_{}, wantedLight_{};
  /** What the texture units hold, and what the waiting quads need: an image, then four atlases. */
  std::array<unsigned, 5> bound_{}, wanted_{};
  Counts counts_;

  GlPainter(std::unique_ptr<Surface> surface, const gl::Functions &functions, std::unique_ptr<Glyphs> glyphs);
  bool initialize();
  [[nodiscard]] unsigned texture(int width, int height, const void *pixels);
  bool resizeTargets(int width, int height);
  void release(std::size_t keep);

  [[nodiscard]] static Transform place(const Scene &scene, const Transform &parent, Scene::Record header);
  [[nodiscard]] static std::optional<Shape> shape(const Transform &place, Scene::Record record,
                                                  const std::vector<Image> &images);
  [[nodiscard]] static Rect bounds(const Shape &shape);
  /** What a layer's records draw inside a clip, without drawing it. */
  [[nodiscard]] static Content measure(const Scene &scene, std::span<const float> body, const Transform &place,
                                       const Rect &clip);
  /** Where a run can draw, if it does. */
  [[nodiscard]] static Rect textBounds(const Scene &scene, const Transform &place, Scene::Record record);
  void text(const Scene &scene, const Level &level, Scene::Record record);
  /** Makes room, clears the surface and shows only what is inside `shown`. */
  void start(int width, int height, const Rect &shown, double now);
  /** Draws the records between two places, and shows the picture. */
  bool draw(const Scene &scene, double now, int width, int height);
  bool draw(const Scene &scene, std::size_t from, std::size_t to, const Level &root);
  /** False if nothing of the layer can show. */
  bool open(const Scene &scene, std::vector<Level> &levels, Scene::Record header, std::span<const float> body);
  void close(const Level &level, const Level &parent);
  /** Sends what follows to a texture of its own, cleared where the pass will show. */
  void divert(const Pass &pass);
  void clip(std::vector<Level> &levels, Scene::Record record);
  /** Ends the turned clip that is open, if any. */
  void endClip(std::vector<Level> &levels);

  void begin(std::size_t depth);
  void emit(const Shape &shape, float alpha, const Rect &region);
  /** Copies what is behind a backdrop. False if it cannot. */
  bool copyBehind(const Shape &shape, const Rect &region);
  void quad(const Shape &shape, const Rect &outer, float top, float bottom, const Color &above, const Color &below);
  [[nodiscard]] float unit(unsigned texture);
  void image(unsigned texture);
  void light(const Color &light);
  void clip(const Rect &rect);
  void scissor(const Rect &rect) const;
  void flush();
  void bind(std::size_t unit, unsigned texture);
};
} // namespace lc::compositor
