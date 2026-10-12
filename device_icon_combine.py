# Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
#
# Host-side compositor for the renderDeviceThumbnail texture path. UE's
# draw_material_to_render_target reliably writes an RT's RGB but NOT its alpha,
# so the render rig produces three fast passes of the same content-drawer icon
# texture and we reconstruct true 8-bit alpha here:
#
#   A = texture drawn with the Widget3DPassThrough_Translucent material over a
#       CLEARED (0,0,0,0) target      -> rgb = tex.rgb * tex.a  (premultiplied)
#   B = same translucent draw over an OPAQUE WHITE (1,1,1,1) target
#                                     -> rgb = tex.rgb*tex.a + (1 - tex.a)
#   C = texture drawn with Widget3DPassThrough_Opaque (straight rgb, alpha=1)
#
# Then per channel  B - A = (1 - tex.a)  ->  tex.a = 1 - (B - A), exact and
# noise-free everywhere. Final = (C.rgb, tex.a). No runtime shader compile, no
# division. Pure Pillow (no numpy) so it runs on the stock miniconda env.
#
# Usage: python device_icon_combine.py A.png B.png C.png OUT.png

import sys
from PIL import Image, ImageChops


def main() -> int:
    if len(sys.argv) < 5:
        print("usage: device_icon_combine.py A.png B.png C.png OUT.png", file=sys.stderr)
        return 2
    a_path, b_path, c_path, out_path = sys.argv[1:5]
    a = Image.open(a_path).convert("RGB")
    b = Image.open(b_path).convert("RGB")
    c = Image.open(c_path).convert("RGB")
    # B - A == (1 - alpha) per channel (ImageChops.subtract clamps at 0, which is
    # correct: where alpha==1 the two passes are identical -> 0 -> alpha 1).
    one_minus_alpha = ImageChops.subtract(b, a)
    alpha = ImageChops.invert(one_minus_alpha).convert("L")
    out = c.copy()
    out.putalpha(alpha)
    out.save(out_path)
    lo, hi = alpha.getextrema()
    print(f"OK {out.size[0]}x{out.size[1]} alpha[{lo},{hi}]")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
