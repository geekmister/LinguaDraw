import BrowserWindow from 'sketch-module-web-view';

export default function (context) {
  const win = new BrowserWindow({
    width: 360,
    height: 500,
    title: 'LinguaDraw',
    resizable: false,
  });

  // @skpm/builder 的 resourceLoader 编译 HTML 文件时自动使用 context.scriptPath
  // 构造正确的 file:// URL，__skpm_run 头部已设 globalThis.context = context
  win.loadURL(require('./ui.html'));

  // 向 WebView 发送日志消息（使用 originalPostMessage 避免回环）
  function logToUI(msg) {
    var escaped = JSON.stringify(String(msg));
    var script = '(window.originalPostMessage || window.postMessage)(' +
      '{isSketchMessage:true, origin:"lingua-draw", args:["log",' + escaped + ']},"*")';
    try {
      win.webContents.executeJavaScript(script);
    } catch (e) {}
  }

  win.webContents.on('close', function () { win.close(); });

  // 用户点击「绘制」- WebView 自行用 fetch() 调用 AI API（不阻塞 Sketch）
  win.webContents.on('draw', function (data) {
    if (!data || !data.prompt) return;
    logToUI('📝 描述: ' + data.prompt);
    logToUI('🔧 模型: ' + (data.model || 'deepseek-v4-flash'));
    logToUI('🌐 WebView 正在请求 AI（不会卡死 Sketch）...');
  });

  // AI 返回 JSON 元素 → 渲染引擎 → 直接执行
  win.webContents.on('aiResult', function (data) {
    if (!data || !data.elements || data.elements.length === 0) {
      logToUI('❌ AI 返回数据为空');
      return;
    }

    // 兜底校验：过滤掉缺少必要坐标的元素
    var validElements = data.elements.filter(function(el) {
      return el.type && typeof el.x === 'number' && typeof el.y === 'number'
        && typeof el.width === 'number' && typeof el.height === 'number';
    });
    if (validElements.length === 0) {
      logToUI('❌ 所有元素缺少必要坐标字段');
      return;
    }
    if (validElements.length < data.elements.length) {
      logToUI('⚠️ ' + (data.elements.length - validElements.length) + ' 个元素被过滤（坐标不完整）');
    }

    logToUI('📥 AI 返回 ' + validElements.length + ' 个元素');
    logToUI(JSON.stringify(validElements, null, 2));

    // 渲染引擎：用过滤后的有效元素生成代码
    var sketchCode = renderEngine({ elements: validElements });
    logToUI('🔨 渲染引擎生成 Sketch 代码:');
    logToUI(sketchCode);

    // 直接在插件上下文中执行（插件自己就有 sketch/dom 权限）
    logToUI('🎨 正在执行绘制...');
    try {
      eval(sketchCode);
      logToUI('✅ 代码执行成功');
      // 选中刚创建的图层
      try {
        var doc = require('sketch/dom').getSelectedDocument();
        if (doc) doc.zoomToFitCanvas();
      } catch (zoomErr) {}
      logToUI('✅✅ 绘制完成');
    } catch (execErr) {
      logToUI('❌ 绘制失败: ' + execErr.message);
    }
  });
}

/**
 * 渲染引擎：JSON → Sketch API 代码
 * 使用官方 sketch/dom API，AI 只输出 JSON 不输出代码，杜绝幻觉
 * 参考：https://developer.sketch.com/reference/api/
 */
function renderEngine(json) {
  const { elements } = json;

  let code = `var sketch = require('sketch/dom');
var document = sketch.getSelectedDocument();
if (!document) { throw new Error('没有打开的 Sketch 文档'); }
var page = document.selectedPage;
var parent = page;
// 如果有选中且是一个容器（Group/Frame/Page），使用选中层为新层的父级
try {
  var sel = document.selectedLayers;
  if (!sel.isEmpty && sel.layers[0] && typeof sel.layers[0].layers !== 'undefined') {
    parent = sel.layers[0];
  }
} catch(e) {}
`;

  var layerNames = [];

  elements.forEach((el, i) => {
    const varName = `layer_${i}`;
    layerNames.push(varName);
    const escapedContent = (el.content || '').replace(/'/g, "\\'");

    switch (el.type) {
      case 'rectangle':
        code += `
var ${varName} = new sketch.ShapePath({
  shapeType: sketch.ShapePath.ShapeType.Rectangle,
  frame: new sketch.Rectangle(${el.x}, ${el.y}, ${el.width}, ${el.height}),
  style: {
    fills: [{ color: '${el.fill || '#DDDDDD'}ff', fillType: sketch.Style.FillType.Color }],
    corners: { radii: ${el.cornerRadius || 0} }
  }
});
parent.layers.push(${varName});
`;
        break;

      case 'text':
        code += `
var ${varName} = new sketch.Text({
  text: '${escapedContent}',
  frame: new sketch.Rectangle(${el.x}, ${el.y}, ${el.width}, ${el.height}),
  alignment: sketch.Text.Alignment.left,
  style: {
    fontSize: ${el.fontSize || 16},
    textColor: '${el.color || '#000000'}ff'
  }
});
parent.layers.push(${varName});
`;
        break;

      case 'oval':
        code += `
var ${varName} = new sketch.ShapePath({
  shapeType: sketch.ShapePath.ShapeType.Oval,
  frame: new sketch.Rectangle(${el.x}, ${el.y}, ${el.width}, ${el.height}),
  style: {
    fills: [{ color: '${el.fill || '#DDDDDD'}ff', fillType: sketch.Style.FillType.Color }]
  }
});
parent.layers.push(${varName});
`;
        break;
    }
  });

  // 选中刚创建的层，让用户立即可见
  code += `\ntry {\n  document.selectedLayers.layers = [${layerNames.join(', ')}];\n} catch(e) {}\n`;

  return code;
}


