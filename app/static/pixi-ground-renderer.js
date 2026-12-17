(() => {
  "use strict";

  const PIXI_MODULE_URL = "https://cdn.jsdelivr.net/npm/pixi.js@8.10.1/dist/pixi.min.mjs";

  async function create(canvas) {
    const PIXI = await import(PIXI_MODULE_URL);
    const app = new PIXI.Application();
    await app.init({
      canvas,
      width: 1,
      height: 1,
      resolution: 1,
      autoDensity: false,
      autoStart: false,
      backgroundAlpha: 0,
      antialias: false,
      preference: "webgl"
    });

    const sprite = new PIXI.Sprite(PIXI.Texture.EMPTY);
    sprite.anchor.set(0, 0);
    app.stage.addChild(sprite);
    app.ticker.stop();
    let texture = null;
    let lastWidth = 0;
    let lastHeight = 0;

    return {
      setSource(source) {
        if (texture?.source?.resource === source) return;
        const nextTexture = PIXI.Texture.from(source);
        sprite.texture = nextTexture;
        const previous = texture;
        texture = nextTexture;
        if (previous) previous.destroy(true);
      },
      render(width, height, ratio, x, y, drawWidth, drawHeight) {
        const pixelWidth = Math.max(1, Math.round(width * ratio));
        const pixelHeight = Math.max(1, Math.round(height * ratio));
        if (pixelWidth !== lastWidth || pixelHeight !== lastHeight) {
          app.renderer.resize(pixelWidth, pixelHeight);
          lastWidth = pixelWidth;
          lastHeight = pixelHeight;
        }
        sprite.position.set(x * ratio, y * ratio);
        sprite.width = drawWidth * ratio;
        sprite.height = drawHeight * ratio;
        app.renderer.render({ container: app.stage });
      },
      destroy() {
        if (texture) texture.destroy(true);
        app.destroy();
      }
    };
  }

  window.KnowcraftPixiGround = Object.freeze({ create });
})();
