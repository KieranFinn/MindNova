/* 沙箱内的适配器。宿主只传配色编号，不读取或重建用户页面、表单、画布。 */
(() => {
  'use strict';
  const html = document.documentElement;
  const host = window.parent;
  const key = location.pathname.slice(1);
  const listen = window.addEventListener.bind(window);
  const dispatch = window.dispatchEvent.bind(window);
  const change = () => dispatch(new Event('mindnova-themechange'));
  const aliases = new Map();
  function role(name, values) {
    for (const value of values.split(' ')) aliases.set(value, name);
  }
  role('bg','bg bg0 background pagebg bodybg pagebackground appbg');
  role('side','side surface0 surface bg1 secondarybg');
  role('card','card cardbg panel panelbg bgcard bgpanel surface1 surfacebg paper');
  role('soft','soft surface2 softbg inputbg bglight bg2 bgsoft bgmuted subtlebg');
  role('line','line border divider hairline linecolor bordercolor stroke');
  role('line-strong','linestrong strongline borderstrong strongborder');
  role('ink','ink fg text foreground maintext textmain primarytext textprimary textcolor titlecolor');
  role('ink-soft','inksoft textsoft textsecondary secondarytext subtitlecolor');
  role('muted','muted sub subtext textmuted lighttext mutedtext hint hintcolor dim');
  role('accent','accent brand primary maincolor accentcolor brandcolor primarycolor');
  role('accent-soft','accentsoft accentlight primarysoft primarylight primarybg accentbg');
  role('accent-hover','accenthover primaryhover brandhover');
  role('on-accent','onaccent onprimary onbrand primaryfg');
  role('danger','danger error dangercolor errorcolor');
  role('danger-soft','dangersoft errorsoft errorbg dangerbg');
  role('warn','warn warning');
  role('warn-soft','warnsoft warningsoft warnbg warningbg');
  const variable = role => 'var(--mn-' + role + ')';
  const alias = name => aliases.get(name.toLowerCase().replace(/[-_]/g,''));
  const paint = document.createElement('canvas');
  paint.width = paint.height = 1;
  const pen = paint.getContext('2d');
  const cache = new Map();
  // 只处理浏览器能识别的单色值，不拼接网页的选择器、地址、函数或代码。
  function color(text) {
    if (!pen || !text || text.length > 96) return;
    if (cache.has(text)) return cache.get(text);
    if (!/^(?:#[\da-f]{3,8}|[a-z]+|(?:rgba?|hsla?)\([\d+.\s,%/-]+\))$/i.test(text)
        || /^(?:currentcolor|inherit|initial|unset|revert|transparent)$/i.test(text)
        || !CSS.supports('color',text)) return;
    pen.fillStyle = text;
    const value = pen.fillStyle;
    let rgb, alpha = 1;
    if (/^#[a-f\d]{6}$/i.test(value)) {
      rgb = [1,3,5].map(i => parseInt(value.slice(i,i+2),16));
    } else {
      const values = String(value).match(/[\d.]+/g)?.map(Number);
      if (values?.length !== 4 || values[3] <= 0) return;
      alpha = values[3];
      rgb = values.slice(0,3);
    }
    const linear = rgb.map(n => n < 11 ? n/3294.6 : ((n/255+.055)/1.055)**2.4);
    const light = .2126*linear[0] + .7152*linear[1] + .0722*linear[2];
    const spread = Math.max(...rgb) - Math.min(...rgb);
    const result = { value, rgb, light, spread, alpha, neutral: spread<=26 || (spread<=42 && light<.045) };
    if (cache.size < 512) cache.set(text,result);
    return result;
  }

  // 对语义色保留原来的色相差异，仅在和背景太接近时，混入能读清的最少量主题墨色。
  const accents = new Map();
  let ink, backgrounds;
  function palette() {
    const styles = getComputedStyle(html);
    const read = name => color(styles.getPropertyValue('--mn-'+name).trim());
    ink = read('ink');
    backgrounds = ['bg','side','card','soft'].map(read).filter(Boolean);
  }
  function contrast(fg, bg) {
    return (Math.max(fg.light,bg.light)+.05)/(Math.min(fg.light,bg.light)+.05);
  }
  function refresh(accent, name) {
    let result = accent;
    if (ink && backgrounds.length) {
      for (let n=1; n<=12 && backgrounds.some(bg=>contrast(result,bg)<4.5); n++) {
        const rgb = accent.rgb.map((v,i)=>Math.round(v+(ink.rgb[i]-v)*n/12));
        result = color('rgb(' + rgb.join(',') + ')') || ink;
      }
    }
    html.style.setProperty(name, result.value);
  }
  function readable(original) {
    let name = accents.get(original);
    if (!name) {
      if (accents.size >= 96) return variable('ink');
      name = '--mn-tone-' + accents.size;
      accents.set(original, name);
      refresh(original, name);
    }
    return 'var(' + name + ')';
  }

  const variables = new Map();
  const reference = text => text.match(/^var\((--[\w-]+)(?:\s*,.*)?\)$/)?.[1];
  function resolve(text) {
    const key = reference(text);
    return key ? variables.get(key) : color(text);
  }
  function tint(token,alpha) {
    return alpha>=.995 ? token : 'color-mix(in srgb,'+token+' '+Math.round(alpha*100)+'%, transparent)';
  }
  function surface(background, page) {
    if (background.alpha<.35) return;
    if (page) return tint(variable('bg'), background.alpha);
    if (background.neutral) return tint(variable(background.light>.91 || background.light<.06 ? 'card' : 'soft'),background.alpha);
    if (background.spread<90 && (background.light>.66 || background.light<.05)) {
      return tint('color-mix(in srgb,var(--mn-card) 80%,' + background.value + ')',background.alpha);
    }
  }
  function gradient(image, page) {
    if (!image || image.length>2400 || !image.includes('gradient(') || /url\(|image-set\(|var\(/i.test(image)) return;
    let stops = 0, solid = false;
    const result = image.replace(/#[a-f\d]{3,8}\b|(?:rgba?|hsla?)\([\d+.\s,%/-]+\)|\b[a-z]+\b/gi,part=>{
      const swatch = color(part);
      if (!swatch || swatch.alpha<.35) return part;
      const use = surface(swatch,false);
      if (!use) { solid = true; return part; }
      if (page && swatch.neutral) return tint(variable(stops++ ? 'side':'bg'),swatch.alpha);
      return use;
    });
    // 颜色本身承载数据的渐变与彩色按钮不做替换。
    return solid ? undefined : result;
  }
  const properties = ['color','background-color','border-top-color','border-right-color',
    'border-bottom-color','border-left-color','outline-color','caret-color','accent-color'];
  const skip = /^--mn-/;
  function apply(style, page, graphic) {
    if (!style || !style.length) return;
    const save = (name,value) => {
      if (value && value!==style.getPropertyValue(name)) style.setProperty(name,value,style.getPropertyPriority(name));
    };
    if (graphic || style.length>256 || style.backgroundClip==='text' || style.webkitBackgroundClip==='text') return;
    const names = [];
    for (let i=0; i<style.length; i++) if (style[i].startsWith('--') && !skip.test(style[i])) names.push(style[i]);
    for (const name of names) {
      const text = style.getPropertyValue(name).trim();
      const literal = color(text);
      if (!literal) continue;
      if (variables.size < 256) variables.set(name,literal);
      const token = alias(name);
      if (token) save(name,tint(variable(token),literal.alpha));
    }
    const bg = (style.backgroundColor || style.background || '').trim();
    const bgName = reference(bg);
    const bgRole = bgName?.startsWith('--mn-') ? bgName.slice(5) : bgName && variables.has(bgName) ? alias(bgName) : undefined;
    const bgValue = resolve(bg);
    const adapted = !bgRole && bgValue && surface(bgValue,page);
    const solid = /^(accent|accent-hover|danger)$/.test(bgRole || '');
    const replacement = gradient(style.backgroundImage,page);
    if (replacement) save('background-image',replacement);
    const kept = (!bgRole && bgValue && bgValue.alpha>=.35 && !adapted)
      || (!replacement && style.backgroundImage?.includes('gradient(') && !style.backgroundImage.includes('--mn-'));
    // 自带鲜明底色的按钮保留原本的配对文字。仅替换不带语义的界面底色和线条。
    for (const prop of properties) {
      const value = style.getPropertyValue(prop).trim();
      if (!value || value.includes('--mn-')) continue;
      if (prop === 'background-color') {
        if (adapted) save(prop,adapted);
        continue;
      }
      const literal = resolve(value);
      if (!literal) continue;
      if (prop==='color') {
        if (solid) save(prop,variable(bgRole==='danger'?'on-danger':'on-accent'));
        else if (kept) save(prop,literal.value);
        else if (!alias(reference(value) || '')) {
          const muted = literal.alpha<.75 || (literal.light>.12 && literal.light<.7);
          save(prop,literal.neutral ? variable(muted?'muted':'ink') : readable(literal));
        }
      } else if (literal.neutral && !alias(reference(value) || '')) {
        save(prop,variable(prop.startsWith('border-') ? 'line' : 'accent'));
      }
    }
    if (adapted && !style.backgroundColor && bgName) save('background-color',adapted);
  }

  // 更新 CSSOM 的原有声明，保持层叠、伪类、媒体查询和脚本的显隐规则，不更换任何 DOM 节点。
  const installed = new WeakSet();
  function stylesheets() {
    let remaining = 2600;
    function rules(list,depth) {
      if (!list || depth>10) return;
      for (let i=0; i<list.length && --remaining>=0; i++) {
        const rule = list[i];
        if (rule.selectorText) {
          const page = /(?:^|,)\s*(?:html|body|:root)(?:\s*,|\s*$)/i.test(rule.selectorText);
          const graphic = /\b(?:svg|canvas|video|img|picture)\b/i.test(rule.selectorText);
          apply(rule.style,page,graphic);
        }
        if (rule.cssRules) rules(rule.cssRules,depth+1);
      }
    }
    for (const sheet of document.styleSheets) {
      if (installed.has(sheet) || sheet.ownerNode?.hasAttribute('data-mn-base')) continue;
      installed.add(sheet);
      try { rules(sheet.cssRules,0); } catch { /* 无法读取的样式表保持原样。 */ }
      if (remaining <= 0) break;
    }
  }

  function inline(node) {
    if (!node || node.namespaceURI !== 'http://www.w3.org/1999/xhtml') return;
    apply(node.style,node===html || node===document.body,/^(CANVAS|VIDEO|IMG|PICTURE)$/.test(node.tagName));
  }
  function install() {
    palette();
    stylesheets();
    const list = document.querySelectorAll('[style]');
    for (let i=0; i<Math.min(list.length,1600); i++) inline(list[i]);
    const watch = new MutationObserver(records=>{
      let budget = 160;
      let addedSheet = false;
      for (const record of records) {
        if (--budget<0) break;
        for (const node of record.addedNodes) {
          if (--budget<0) break;
          if (node.nodeType!==1) continue;
          if (node.tagName==='STYLE') addedSheet=true;
          if (node.hasAttribute('style')) inline(node);
          if (!node.firstElementChild) continue;
          for (const child of node.querySelectorAll('style,[style]')) {
            if (--budget<0) break;
            if (child.tagName==='STYLE') addedSheet=true;
            else inline(child);
          }
        }
      }
      if (addedSheet) stylesheets();
    });
    watch.observe(html,{childList:true,subtree:true});
  }
  listen('DOMContentLoaded',()=>{
    try { install(); } catch { /* 不匹配的旧页面仍允许交互。 */ }
  },{once:true});
  listen('message',event=>{
    const data=event.data;
    if (event.source!==host || data?.channel!=='mindnova-visibility' || data.key!==key ||
        !['light','archive','workshop','hologram'].includes(data.theme) || data.theme===html.dataset.mnTheme) return;
    html.dataset.mnTheme = data.theme;
    palette();
    accents.forEach((name,accent)=>refresh(accent,name));
    change();
  });
})();
