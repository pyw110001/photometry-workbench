"""Exercise the built workbench and optionally compare the same fixture with the public reference."""

import argparse
import json
import re
from pathlib import Path

from playwright.sync_api import expect, sync_playwright


ROOT = Path(__file__).resolve().parents[1]
DEFAULT_ARTIFACTS = ROOT / "output" / "qa"
METRICS = {
    "lumen-average": "resultLumenAvg",
    "direct-average": "resultDirectAvg",
    "illuminance-min": "resultMin",
    "illuminance-max": "resultMax",
    "uniformity-avg": "resultUniformAvg",
    "uniformity-max": "resultUniformMax",
    "power-density": "resultLpd",
    "installed-count": "resultQty",
    "arrangement": "arrangement",
}


def download(page, name):
    with page.expect_download() as handle:
        page.get_by_role("button", name=name, exact=True).click()
    result = handle.value
    assert result.failure() is None
    path = Path(result.path())
    return path.read_bytes()


def observe_grid(page):
    expect(page.locator(".room-plot")).to_have_attribute("aria-busy", "false")
    return {metric: page.get_by_test_id(metric).inner_text() for metric in METRICS}


def import_bytes(page, selector, name, content):
    page.locator(selector).set_input_files({"name": name, "mimeType": "text/plain", "buffer": content})


def drop_fixture(page, name, content):
    transfer = page.evaluate_handle(
        """({name, text}) => {
          const transfer = new DataTransfer();
          transfer.items.add(new File([text], name, {type: 'text/plain'}));
          return transfer;
        }""",
        {"name": name, "text": content.decode("ascii")},
    )
    target = page.locator("#calculator")
    target.dispatch_event("dragenter", {"dataTransfer": transfer})
    expect(page.locator(".file-drop-overlay")).to_be_visible()
    target.dispatch_event("drop", {"dataTransfer": transfer})
    expect(page.locator(".file-drop-overlay")).to_be_hidden()
    transfer.dispose()


def verify_overflow(page):
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1"), page.url


def print_page(page, name, path):
    selector = ".calculator-print-sheet canvas" if name == "打印" else ".report-print-plot canvas, .report-plot > canvas"
    page.wait_for_function(
        """selector => {
          const canvas = document.querySelector(selector);
          if (!canvas || canvas.width < 320) return false;
          const bytes = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
          return bytes.some((value, index) => index % 4 === 3 && value > 0);
        }""",
        arg=selector,
    )
    page.evaluate("() => { window.printInvocations = 0; window.print = () => { window.printInvocations++; }; }")
    page.get_by_role("button", name=name, exact=True).click()
    assert page.evaluate("window.printInvocations") == 1
    data = page.pdf(path=path, prefer_css_page_size=True, print_background=True)
    assert data.startswith(b"%PDF-")
    assert len(re.findall(rb"/Type\s*/Page\b", data)) == 1, f"Expected a single A4 page in {path.name}"


def verify_main_flow(browser, url, artifacts):
    context = browser.new_context(
        viewport={"width": 1536, "height": 1024}, accept_downloads=True,
        color_scheme="light", reduced_motion="reduce",
    )
    context.grant_permissions(["clipboard-read", "clipboard-write"], origin=url.rstrip("/"))
    context.route("**/*", lambda route: route.continue_() if route.request.url.startswith(url) else route.abort())
    page = context.new_page()
    page.set_default_timeout(7000)
    errors = []
    page.on("pageerror", lambda err: errors.append(str(err)))
    page.goto(url + "#generator")
    expect(page.get_by_role("heading", name="灯具与配光参数")).to_be_visible()
    expect(page.locator(".metric-strip")).to_contain_text("1,000")
    verify_overflow(page)
    page.screenshot(path=artifacts / "generator-1536.png")

    page.get_by_role("button", name="角度表", exact=True).click()
    expect(page.locator(".angle-table tbody tr")).to_have_count(7)
    page.screenshot(path=artifacts / "angle-table-1536.png")
    page.get_by_role("button", name="添加角度").click()
    expect(page.locator(".angle-table tbody tr")).to_have_count(8)
    page.locator(".angle-table tbody tr").nth(1).locator("input").first.fill("0")
    expect(page.get_by_role("alert")).to_contain_text("互不重复")
    expect(page.get_by_role("button", name="下载 IES", exact=True)).to_be_disabled()
    page.get_by_role("button", name="重置", exact=True).click()

    page.get_by_role("link", name="配光报告", exact=True).click()
    expect(page.get_by_role("heading", name="DL-36 配光报告")).to_be_visible()
    expect(page.get_by_role("heading", name="分区光通量")).to_be_visible()
    page.screenshot(path=artifacts / "photometry-report-1536.png")
    print_page(page, "打印 / 保存 PDF", artifacts / "photometry-report.pdf")

    page.get_by_role("link", name="生成器", exact=True).click()
    page.get_by_label("配光平面", exact=True).select_option("axis")
    page.get_by_text("IES 文本", exact=True).click()
    preview = page.get_by_label("IES 文件文本").text_content()
    ies = download(page, "下载 IES")
    ldt = download(page, "下载 LDT")
    assert ies == preview.encode("ascii")
    assert ies.startswith(b"IESNA:LM-63-2002\r\n")
    assert ldt.splitlines()[2] == b"1"
    page.get_by_role("button", name="复制 IES", exact=True).click()
    expect(page.get_by_role("status")).to_contain_text("已复制 IES 文本")
    assert page.evaluate("navigator.clipboard.readText()").replace("\r\n", "\n") == preview.replace("\r\n", "\n")
    (artifacts / "DL-36.ies").write_bytes(ies)
    (artifacts / "DL-36.ldt").write_bytes(ldt)

    page.get_by_role("button", name="转入照度计算", exact=True).click()
    page.wait_for_url("**/#calculator")
    page.get_by_role("button", name="直射照度", exact=True).click()
    default = observe_grid(page)
    assert default == {
        "lumen-average": "325 lx", "direct-average": "500 lx",
        "illuminance-min": "209 lx", "illuminance-max": "639 lx",
        "uniformity-avg": "0.42", "uniformity-max": "0.33",
        "power-density": "5.6 W/m²", "installed-count": "28", "arrangement": "7 × 4",
    }, default

    for name, value in [("平面", "plan"), ("轴测", "iso"), ("X 向立面", "x"), ("Y 向立面", "y")]:
        page.get_by_role("button", name=name, exact=True).click()
        expect(page.locator(".room-plot")).to_have_attribute("data-view", value)
        expect(page.locator(".room-plot canvas")).to_have_accessible_name(re.compile(name))
        legend = page.locator(".room-figure .heat-key")
        if value in ("plan", "iso"):
            expect(legend).to_be_visible()
        else:
            expect(legend).to_have_count(0)
        assert observe_grid(page) == default
        page.screenshot(path=artifacts / f"calculator-{value}-1536.png")
    fingerprint = page.locator(".room-plot canvas").evaluate("canvas => canvas.toDataURL()")
    page.get_by_label("布置尺寸", exact=True).check()
    with_spacing = page.locator(".room-plot canvas").evaluate("canvas => canvas.toDataURL()")
    assert with_spacing != fingerprint
    page.get_by_label("空间尺寸", exact=True).uncheck()
    assert page.locator(".room-plot canvas").evaluate("canvas => canvas.toDataURL()") != with_spacing
    expect(page.get_by_label("布置尺寸", exact=True)).to_be_checked()
    page.get_by_text("显示腔室系数信息", exact=True).click()
    expect(page.locator(".cavity-details")).to_contain_text("0.58")

    page.locator("#room-target").fill("450")
    raised = observe_grid(page)
    assert (raised["lumen-average"], raised["arrangement"], raised["installed-count"]) == ("465 lx", "8 × 5", "40")
    page.locator("#room-quantity").fill("12")
    manual_count = observe_grid(page)
    assert (manual_count["lumen-average"], manual_count["arrangement"], manual_count["installed-count"]) == ("139 lx", "6 × 2", "12")
    page.get_by_label("采样网格", exact=True).select_option("40")
    page.get_by_label("安装方式", exact=True).select_option("suspended")
    page.get_by_label("安装高度", exact=True).fill("2.6")
    suspended = observe_grid(page)
    assert (suspended["lumen-average"], suspended["direct-average"]) == ("147 lx", "234 lx")

    page.get_by_label("单位", exact=True).select_option("imperial")
    page.get_by_label("语言", exact=True).select_option("en")
    expect(page.get_by_role("heading", name="Interior illuminance calculator")).to_be_visible()
    assert observe_grid(page)["direct-average"].endswith(" fc")
    page.get_by_label("Language", exact=True).select_option("zh")
    page.get_by_label("单位", exact=True).select_option("metric")
    page.get_by_label("自动布置", exact=True).uncheck()
    page.get_by_label("行数", exact=True).fill("3")
    page.get_by_label("列数", exact=True).fill("4")
    assert observe_grid(page)["arrangement"] == "4 × 3"
    page.get_by_role("button", name="重置", exact=True).click()
    expect(page.get_by_text("未载入文件", exact=True)).to_be_visible()

    picker = 'input[type="file"]'
    import_bytes(page, picker, "DL-36.ies", ies)
    expect(page.get_by_role("heading", name="计算结果 · A")).to_be_visible()
    page.get_by_role("button", name="直射照度", exact=True).click()
    from_ies = observe_grid(page)
    drop_fixture(page, "DL-36.ldt", ldt)
    expect(page.get_by_role("heading", name="计算结果 · B")).to_be_visible()
    assert observe_grid(page) == from_ies
    expect(page.get_by_role("heading", name="方案比较")).to_be_visible()
    page.locator(".fixture-panel").screenshot(path=artifacts / "scheme-comparison.png")
    page.get_by_role("button", name="A", exact=True).click()
    assert observe_grid(page) == default
    import_bytes(page, picker, "invalid.ies", b"invalid test input")
    expect(page.get_by_role("alert")).to_contain_text("配光文件无法读取")
    expect(page.get_by_role("heading", name="计算结果 · A")).to_be_visible()
    print_page(page, "打印", artifacts / "lighting-layout.pdf")

    for width, height in [(1024, 768), (390, 844)]:
        page.set_viewport_size({"width": width, "height": height})
        for route, heading in [("calculator", "室内照度计算"), ("generator", "灯具与配光参数"), ("report", "配光报告")]:
            page.goto(url + "#" + route)
            expect(page.get_by_role("heading", name=heading, exact=True)).to_be_visible()
            verify_overflow(page)
            if route == "calculator":
                page.get_by_role("button", name="重置", exact=True).click()
                import_bytes(page, picker, "DL-36.ies", ies)
                page.get_by_role("button", name="直射照度", exact=True).click()
                assert observe_grid(page) == default
                page.get_by_role("button", name="平面", exact=True).click()
            page.evaluate("window.scrollTo(0, 0)")
            page.screenshot(path=artifacts / f"{route}-{width}.png", full_page=width == 390)
    assert not errors, errors
    context.close()
    return ies, {"default": default, "raised": raised, "manual_count": manual_count, "suspended": suspended}


def verify_reflection(browser, url, artifacts):
    context = browser.new_context(
        viewport={"width": 1536, "height": 1024}, accept_downloads=True,
        color_scheme="dark", reduced_motion="reduce",
    )
    page = context.new_page()
    page.set_default_timeout(7000)
    errors = []
    workers = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.on("worker", lambda worker: workers.append(worker))
    page.goto(url + "#generator")
    page.get_by_label("灯具型号", exact=True).fill("Reflection-60")
    page.get_by_label("配光平面", exact=True).select_option("axis")
    page.get_by_label("C0–C180 光束角", exact=True).fill("60")
    page.get_by_label("单颗光通量", exact=True).fill("2000")
    page.get_by_label("功率", exact=True).fill("20")
    ies = download(page, "下载 IES")
    ldt = download(page, "下载 LDT")
    page.get_by_role("link", name="照度计算", exact=True).click()
    picker = 'input[type="file"]'
    import_bytes(page, picker, "Reflection-60.ies", ies)

    plot = page.locator(".room-plot")
    chart = plot.locator("canvas")
    legend = page.locator(".room-figure .heat-key")
    total = page.get_by_role("button", name="总照度", exact=True)
    direct = page.get_by_role("button", name="直射照度", exact=True)
    reflected = page.get_by_role("button", name="反射照度", exact=True)
    page.get_by_role("button", name="平面", exact=True).click()
    expect(total).to_have_attribute("aria-pressed", "true")
    page.get_by_label("自动布置", exact=True).uncheck()
    for field, value in [
        ("宽度 Y", "10"), ("高度 Z", "10"), ("行数", "4"), ("列数", "4"),
        ("X 向间距", "2.4"), ("Y 向间距", "3"),
    ]:
        page.get_by_label(field, exact=True).fill(value)
    page.get_by_label("采样网格", exact=True).select_option("40")
    walls = page.get_by_label("墙面", exact=True)
    ceiling = page.get_by_label("天花", exact=True)
    floor = page.get_by_label("地面", exact=True)

    def readings():
        observe_grid(page)
        output = {}
        for name in ("direct", "reflected", "total"):
            value = page.get_by_test_id(name + "-average").inner_text()
            output[name] = float(value.split()[0].replace(",", ""))
        return output

    comparisons = {}
    images = []
    for ratio in ("10", "50", "90"):
        walls.fill(ratio)
        values = readings()
        expect(page.get_by_test_id("arrangement")).to_have_text("4 × 4")
        expect(page.get_by_test_id("installed-count")).to_have_text("16")
        expect(page.get_by_test_id("fixture-spacing")).to_have_text("2.4 × 3 m")
        expect(legend).to_contain_text("总照度 (lx)")
        assert abs(values["direct"] + values["reflected"] - values["total"]) <= 0.15
        comparisons[ratio] = values
        images.append(chart.evaluate("canvas => canvas.toDataURL()"))
        if ratio in ("10", "90"):
            page.evaluate("window.scrollTo(0, 0)")
            page.screenshot(path=artifacts / f"reflection-wall-{ratio}.png")

    assert len(set(images)) == 3
    assert len({values["direct"] for values in comparisons.values()}) == 1
    for metric in ("reflected", "total"):
        assert comparisons["10"][metric] < comparisons["50"][metric] < comparisons["90"][metric]
    baseline = comparisons["90"]

    ceiling.fill("30")
    low_ceiling = readings()
    assert low_ceiling["direct"] == baseline["direct"] and low_ceiling["total"] < baseline["total"]
    ceiling.fill("70")
    floor.fill("50")
    high_floor = readings()
    assert high_floor["direct"] == baseline["direct"] and high_floor["total"] > baseline["total"]
    floor.fill("20")

    for ratio in ("10", "90", "20", "50", "90"):
        walls.fill(ratio)
    assert readings() == baseline
    assert len(workers) == 1, "Material changes should reuse the background worker"

    total_minimum = page.get_by_test_id("illuminance-min").inner_text()
    total_uniformity = page.get_by_test_id("uniformity-avg").inner_text()
    reflected.click()
    expect(plot).to_have_attribute("data-layer", "reflected")
    expect(legend).to_contain_text("反射照度 (lx)")
    assert page.get_by_test_id("illuminance-min").inner_text() != total_minimum
    assert page.get_by_test_id("uniformity-avg").inner_text() != total_uniformity
    expect(page.locator(".print-geometry")).to_contain_text("照度图层 · 反射照度")
    print_page(page, "打印", artifacts / "reflected-illuminance.pdf")

    total.click()
    expect(page.locator(".print-geometry")).to_contain_text("墙面 90%")
    expect(page.locator(".print-geometry")).to_contain_text("照度图层 · 总照度")
    print_page(page, "打印", artifacts / "total-illuminance.pdf")

    import_bytes(page, picker, "Reflection-60.ldt", ldt)
    expect(page.get_by_role("heading", name="计算结果 · B")).to_be_visible()
    assert readings() == baseline

    for field in (ceiling, walls, floor):
        field.fill("0")
    zero = readings()
    assert zero["reflected"] == 0 and zero["total"] == zero["direct"]
    for field in (ceiling, walls, floor):
        field.fill("99")
    expect(page.locator(".room-reflection-note")).to_contain_text("64 轮")
    assert readings()["total"] > baseline["total"]
    for field in (ceiling, walls, floor):
        field.fill("100")
    expect(page.locator(".room-reflection-note")).to_contain_text("没有有限稳态值")
    expect(page.get_by_test_id("total-average")).to_have_text("—")
    expect(page.get_by_role("button", name="打印", exact=True)).to_be_disabled()
    direct.click()
    expect(legend).to_contain_text("直射照度 (lx)")
    expect(page.get_by_role("button", name="打印", exact=True)).to_be_enabled()

    for field, value in [(ceiling, "70"), (walls, "90"), (floor, "20")]:
        field.fill(value)
    total.click()
    assert readings() == baseline
    page.get_by_label("单位", exact=True).select_option("imperial")
    observe_grid(page)
    expect(page.get_by_test_id("total-average")).to_contain_text("fc")
    expect(legend).to_contain_text("总照度 (fc)")
    page.get_by_label("单位", exact=True).select_option("metric")
    assert readings() == baseline

    page.set_viewport_size({"width": 390, "height": 844})
    expect(total).to_have_attribute("aria-pressed", "true")
    verify_overflow(page)
    page.evaluate("window.scrollTo(0, 0)")
    page.screenshot(path=artifacts / "reflection-mobile-390.png", full_page=True)
    assert not errors, errors
    context.close()
    return {"wall_percent": comparisons, "zero": zero, "ceiling_30_percent": low_ceiling, "floor_50_percent": high_floor}


def verify_calculation_conditions(browser, url, artifacts, fixture):
    context = browser.new_context(viewport={"width": 1536, "height": 1024}, color_scheme="light", reduced_motion="reduce")
    page = context.new_page()
    page.set_default_timeout(7000)
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.goto(url + "#calculator")
    import_bytes(page, 'input[type="file"]', "Conditions-36.ies", fixture)

    def field(name):
        return page.get_by_label(name, exact=True)

    def readings():
        observe_grid(page)
        return {
            layer: float(page.get_by_test_id(layer + "-average").inner_text().split()[0].replace(",", ""))
            for layer in ("direct", "reflected", "total")
        }

    field("数量").fill("27")
    expect(page.get_by_test_id("arrangement")).to_have_text("9 × 3")
    field("自动布置").uncheck()
    page.get_by_role("button", name="平面", exact=True).click()
    before = readings()
    chart = page.locator(".room-plot canvas")
    original_heatmap = chart.evaluate("canvas => canvas.toDataURL()")

    field("采样网格").select_option("custom")
    field("采样列数").fill("9")
    field("采样行数").fill("5")
    page.get_by_text("工作面退边", exact=True).click()
    for name, value in [("X 起端", "0.6"), ("X 末端", "1.2"), ("Y 起端", "0.3"), ("Y 末端", "0.5")]:
        field(name).fill(value)
    custom = readings()
    for identifier, text in [("calculation-x", "0.6–8.8 m"), ("calculation-y", "0.3–4.5 m"), ("calculation-grid", "9 × 5")]:
        expect(page.get_by_test_id(identifier)).to_have_text(text)
    assert custom != before
    assert chart.evaluate("canvas => canvas.toDataURL()") != original_heatmap
    expect(page.locator(".room-results .room-block", has=page.get_by_role("heading", name="布灯预估")).get_by_test_id("lumen-average")).to_be_visible()

    field("光中心高度").fill("2.9")
    measured_height = readings()
    assert measured_height["direct"] != custom["direct"]
    field("维护系数 (MF)").fill("0.8")
    for output in ("25", "100", "75", "50"):
        field("灯具输出比例").fill(output)
    scaled = readings()
    assert all(abs(scaled[layer] - measured_height[layer] * 0.4) < 0.08 for layer in scaled), (measured_height, scaled)
    expect(page.get_by_test_id("arrangement")).to_have_text("9 × 3")
    geometry = page.locator(".print-geometry")
    for text in ("X 计算范围 0.6–8.8 m", "Y 计算范围 0.3–4.5 m", "采样网格 9 × 5", "安装高度 3 m · 光中心高度 2.9 m", "维护系数 (MF) 0.8", "灯具输出比例 50 %"):
        expect(geometry).to_contain_text(text)
    print_page(page, "打印", artifacts / "calculation-conditions.pdf")
    page.evaluate("window.scrollTo(0, 0)")
    page.screenshot(path=artifacts / "calculation-conditions-desktop-1536.png", full_page=True)

    page.get_by_role("button", name="轴测", exact=True).click()
    assert readings() == scaled
    field("采样行数").fill("0")
    expect(page.get_by_role("alert")).to_contain_text("采样行列须为正整数")
    expect(page.get_by_role("button", name="打印", exact=True)).to_be_disabled()
    field("采样行数").fill("1")
    observe_grid(page)
    expect(page.locator(".room-figure .contour-swatch")).to_have_count(0)
    field("采样行数").fill("5")
    field("灯具输出比例").fill("0")
    assert readings() == {"total": 0, "direct": 0, "reflected": 0}
    field("灯具输出比例").fill("50")
    assert readings() == scaled

    page.set_viewport_size({"width": 390, "height": 844})
    verify_overflow(page)
    page.evaluate("window.scrollTo(0, 0)")
    page.screenshot(path=artifacts / "calculation-conditions-mobile-390.png", full_page=True)
    assert not errors, errors
    context.close()
    return {"original": before, "setbacks_and_fixed_grid": custom, "photometric_height_2.9_m": measured_height, "mf_0.8_output_50_percent": scaled}


def watch_motion(page):
    page.evaluate(
        """() => {
          const selectors = ['.page-transition', '.generator-mode-content', '.room-plot'];
          window.workbenchMotion = new Set();
          new MutationObserver(records => {
            for (const { target } of records) {
              if (!target.style.transform && !target.style.opacity) continue;
              const selector = selectors.find(candidate => target.matches(candidate));
              if (selector) window.workbenchMotion.add(selector);
            }
          }).observe(document, { subtree: true, attributes: true, attributeFilter: ['style'] });
        }"""
    )


def wait_for_motion_cleanup(page, selector):
    page.wait_for_function(
        """selector => {
          const element = document.querySelector(selector);
          return element && !element.style.transform && !element.style.opacity;
        }""",
        arg=selector,
    )


def verify_theme_and_motion(browser, url, fixture, artifacts):
    context = browser.new_context(
        viewport={"width": 1536, "height": 1024}, color_scheme="dark", reduced_motion="reduce",
    )
    page = context.new_page()
    page.set_default_timeout(7000)
    errors = []
    page.on("pageerror", lambda err: errors.append(str(err)))
    page.goto(url + "#generator")
    root = page.locator("html")
    toggle = page.get_by_role("button", name="深色模式")
    expect(root).to_have_attribute("data-theme", "dark")
    expect(toggle).to_have_attribute("aria-pressed", "true")
    form = page.locator(".generator-form")
    dark_surface = form.evaluate("node => getComputedStyle(node).backgroundColor")
    page.screenshot(path=artifacts / "dark-generator-1536.png")
    model = page.get_by_label("灯具型号", exact=True)
    model.fill("Theme test")
    toggle.focus()
    toggle.press("Space")
    expect(root).to_have_attribute("data-theme", "light")
    expect(toggle).to_have_attribute("aria-pressed", "false")
    expect(model).to_have_value("Theme test")
    assert form.evaluate("node => getComputedStyle(node).backgroundColor") != dark_surface
    page.reload()
    expect(root).to_have_attribute("data-theme", "light")
    toggle.click()
    page.emulate_media(color_scheme="light")
    page.reload()
    expect(root).to_have_attribute("data-theme", "dark")
    expect(toggle).to_have_attribute("aria-pressed", "true")

    watch_motion(page)
    page.get_by_role("button", name="角度表", exact=True).click()
    expect(page.locator(".angle-table")).to_be_visible()
    page.screenshot(path=artifacts / "dark-angle-table-1536.png")
    page.get_by_role("button", name="重置", exact=True).click()
    page.get_by_role("button", name="转入照度计算", exact=True).click()
    metrics = observe_grid(page)
    chart = page.locator(".room-plot canvas")
    for label, view in [("平面", "plan"), ("轴测", "iso"), ("X 向立面", "x"), ("Y 向立面", "y")]:
        page.get_by_role("button", name=label, exact=True).click()
        expect(page.locator(".room-plot")).to_have_attribute("data-view", view)
        expect(chart).to_have_accessible_name(re.compile(label))
        assert observe_grid(page) == metrics
        page.screenshot(path=artifacts / f"dark-calculator-{view}-1536.png")
    dark_chart = chart.evaluate("canvas => canvas.toDataURL()")
    toggle.click()
    assert observe_grid(page) == metrics
    assert chart.evaluate("canvas => canvas.toDataURL()") != dark_chart
    toggle.click()
    expect(root).to_have_attribute("data-theme", "dark")
    print_page(page, "打印", artifacts / "dark-lighting-layout.pdf")

    page.get_by_role("link", name="配光报告", exact=True).click()
    expect(page.locator(".report-screen-plot")).to_be_visible()
    expect(page.locator(".report-print-plot")).to_be_hidden()
    page.screenshot(path=artifacts / "dark-photometry-report-1536.png")
    page.emulate_media(media="print")
    expect(page.locator(".report-print-plot")).to_be_visible()
    expect(page.locator(".report-screen-plot")).to_be_hidden()
    expect(page.locator(".report-sheet")).to_have_css("background-color", "rgb(255, 255, 255)")
    page.emulate_media(media="null")
    print_page(page, "打印 / 保存 PDF", artifacts / "dark-photometry-report.pdf")
    assert page.evaluate("window.workbenchMotion.size") == 0

    for width in (390, 691):
        page.set_viewport_size({"width": width, "height": 844})
        for route in ("generator", "calculator", "report"):
            page.goto(url + "#" + route)
            expect(page.locator("#" + route)).to_be_visible()
            expect(toggle).to_be_in_viewport()
            verify_overflow(page)
            if width == 390 and route == "generator":
                page.screenshot(path=artifacts / "dark-generator-390.png")
        if width == 691:
            page.goto(url + "#calculator")
            page.get_by_label("语言", exact=True).select_option("en")
            expect(page.get_by_role("button", name="Dark mode")).to_be_in_viewport()
            verify_overflow(page)
    context.close()
    assert not errors, errors

    context = browser.new_context(color_scheme="light", reduced_motion="no-preference")
    page = context.new_page()
    page.set_default_timeout(7000)
    page.on("pageerror", lambda err: errors.append(str(err)))
    page.goto(url + "#generator")
    watch_motion(page)
    expect(page.locator("html")).to_have_attribute("data-theme", "light")
    page.get_by_label("灯具型号", exact=True).fill("Motion test")
    page.get_by_role("button", name="角度表", exact=True).click()
    expect(page.locator(".angle-table")).to_be_visible()
    page.wait_for_function("window.workbenchMotion.has('.generator-mode-content')")
    wait_for_motion_cleanup(page, ".generator-mode-content")

    page.get_by_role("button", name="转入照度计算", exact=True).click()
    observe_grid(page)
    page.wait_for_function("window.workbenchMotion.has('.page-transition')")
    wait_for_motion_cleanup(page, ".page-transition")
    page.locator("#room-target").fill("450")
    edited = observe_grid(page)
    page.get_by_role("button", name="X 向立面", exact=True).click()
    expect(page.locator(".room-plot")).to_have_attribute("data-view", "x")
    page.wait_for_function("window.workbenchMotion.has('.room-plot')")
    wait_for_motion_cleanup(page, ".room-plot")
    assert observe_grid(page) == edited

    import_bytes(page, 'input[type="file"]', "DL-36.ies", fixture)
    expect(page.get_by_role("button", name="B", exact=True)).to_have_attribute("aria-pressed", "true")
    wait_for_motion_cleanup(page, ".room-plot")
    page.evaluate("window.workbenchMotion.delete('.room-plot')")
    page.get_by_role("button", name="A", exact=True).click()
    page.wait_for_function("window.workbenchMotion.has('.room-plot')")
    wait_for_motion_cleanup(page, ".room-plot")
    assert observe_grid(page) == edited

    page.evaluate(
        """async () => {
          for (const target of ['#report', '#calculator', '#generator']) {
            const changed = new Promise(resolve => addEventListener('hashchange', resolve, { once: true }));
            location.hash = target;
            await changed;
          }
        }"""
    )
    expect(page.get_by_label("灯具型号", exact=True)).to_have_value("Motion test")
    expect(page.locator(".angle-table")).to_be_visible()
    wait_for_motion_cleanup(page, ".page-transition")
    page.get_by_role("link", name="照度计算", exact=True).click()
    expect(page.locator("#room-target")).to_have_value("450")
    expect(page.locator(".room-plot")).to_have_attribute("data-view", "x")
    assert observe_grid(page) == edited
    wait_for_motion_cleanup(page, ".page-transition")
    context.close()
    assert not errors, errors
    return {"theme_persistence": True, "print_themes": True, "motion": True, "reduced_motion": True, "rapid_navigation": True}


def normalize(value):
    return re.sub(r"\s*[x×]\s*", " × ", value.split(" lx")[0].split(" W/m²")[0]).strip()


def verify_reference(browser, fixture, actual):
    context = browser.new_context()
    page = context.new_page()
    page.set_default_timeout(7000)
    page.goto("https://shaowt.cn/interior-lighting/", wait_until="domcontentloaded", timeout=20000)
    expect(page.get_by_text("Direct Avg Check", exact=True)).to_be_visible()
    context.set_offline(True)
    import_bytes(page, "#iesFile", "DL-36.ies", fixture)
    expect(page.locator("#fileName")).to_have_text("DL-36.ies")

    reference = {}
    for name, edits in [
        ("default", []),
        ("raised", [("#targetLux", "450")]),
        ("manual_count", [("#targetQty", "12")]),
        ("suspended", [("#sampleMode", "40"), ("#ceilingType", "suspended"), ("#mountingHeight", "2.6")]),
    ]:
        for selector, value in edits:
            control = page.locator(selector)
            if selector in ("#sampleMode", "#ceilingType"):
                control.select_option(value)
            else:
                control.fill(value)
                control.press("Tab")
        results = {key: normalize(page.locator("#" + ref).inner_text()) for key, ref in METRICS.items()}
        expected = {key: normalize(value) for key, value in actual[name].items()}
        assert results == expected, (name, results, expected)
        reference[name] = results
    context.close()
    return reference


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--url", default="http://127.0.0.1:4175/")
    parser.add_argument("--reference", action="store_true", help="Also test the public calculator using only the generated benchmark IES.")
    parser.add_argument("--artifacts", type=Path, default=DEFAULT_ARTIFACTS)
    args = parser.parse_args()
    artifacts = args.artifacts
    artifacts.mkdir(parents=True, exist_ok=True)
    url = args.url.rstrip("/") + "/"
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(channel="chrome", headless=True)
        fixture, metrics = verify_main_flow(browser, url, artifacts)
        output = {
            "workbench": metrics,
            "theme_and_motion": verify_theme_and_motion(browser, url, fixture, artifacts),
            "reflection": verify_reflection(browser, url, artifacts),
            "calculation_conditions": verify_calculation_conditions(browser, url, artifacts, fixture),
        }
        if args.reference:
            output["reference"] = verify_reference(browser, fixture, metrics)
        (artifacts / "browser-results.json").write_text(json.dumps(output, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        browser.close()
    print("Browser flows, downloads, reflection, calculation conditions, theme, motion and print verified. Artifacts:", artifacts)


if __name__ == "__main__":
    main()
