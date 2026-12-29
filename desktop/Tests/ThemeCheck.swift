import AppKit

extension AppCheck {
    /// 设置窗口已打开。在 WKWebView 每个渲染帧上读取真正的标题字色和底色。
    func checkTheme() async {
        await step("四种外观切换逐帧核对对比度，原生窗口同步变色") {
            let summary = try await page("""
                (await until(() => $('dialog nav [data-page=appearance]'))).click();
                const ctx = document.createElement('canvas').getContext('2d', {willReadFrequently: true});
                const lum = value => {
                  ctx.fillStyle = value; ctx.fillRect(0,0,1,1);
                  const c = Array.from(ctx.getImageData(0,0,1,1).data).slice(0,3).map(x => x/255)
                    .map(x => x <= .04045 ? x/12.92 : ((x+.055)/1.055)**2.4);
                  return .2126*c[0]+.7152*c[1]+.0722*c[2];
                };
                let least = 100, frames = 0;
                for (const name of ['档案', '全息', '工坊', '明亮']) {
                  await press(name);
                  const now = performance.now();
                  do {
                    await new Promise(requestAnimationFrame);
                    let a = lum(getComputedStyle($('dialog h2')).color);
                    let b = lum(getComputedStyle($('dialog')).backgroundColor);
                    least = Math.min(least,(Math.max(a,b)+.05)/(Math.min(a,b)+.05));
                    frames++;
                  // 保留原来的采样时长。繁忙窗口如仍在换色，继续逐帧核对直到过渡结束。
                  } while (performance.now() < now+420 || (document.documentElement.dataset.shifting && performance.now() < now+1600));
                  if (document.documentElement.dataset.shifting) throw Error('切色未完成');
                }
                if (least < 4.5 || frames < 8) throw Error('换色时对比度不足或没有采集到过渡帧 '+least+' '+frames);
                return frames+' 帧，最小对比度 '+least.toFixed(2);
                """) as? String
            print("  \(summary ?? "无采样")")
            expect(main.window.appearance?.name == .aqua, "外壳已切回浅色")
            let color = main.window.backgroundColor.usingColorSpace(.sRGB)!
            let channels = [color.redComponent, color.greenComponent, color.blueComponent].map { Int(round($0 * 255)) }
            let target = try await page("return getComputedStyle(document.documentElement).getPropertyValue('--window-side').trim()")
            let hex = "#" + channels.map { String(format: "%02x", $0) }.joined()
            expect(target as? String == hex, "应用窗口使用目标色 \(hex)")
        }
    }
}
