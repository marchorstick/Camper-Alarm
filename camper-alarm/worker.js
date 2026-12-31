// Personenerkennung im Hintergrund, damit Bild und Knöpfe flüssig bleiben
let model;
onmessage = async e => {
  const m = e.data;
  try {
    if (m.type === 'load') {
      importScripts('tf.min.js', 'coco-ssd.min.js');
      await tf.ready();
      if (tf.getBackend() !== 'webgl') throw new Error('kein WebGL im Worker');
      model = await cocoSsd.load({ base: 'lite_mobilenet_v2', modelUrl: new URL('modell.json', location.href).href });
      await model.detect(new ImageData(320, 240));
      postMessage({ type: 'ready' });
    } else postMessage({ id: m.id, r: await model.detect(m.img, 12, .3) });
  } catch (x) { postMessage({ type: m.type === 'load' ? 'fail' : 'err', id: m.id, msg: String(x && x.message || x) }); }
};
