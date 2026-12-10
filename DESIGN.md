# Design

TitanOS currently ships a light interface with a lavender page background, white panels, and a blue-violet primary accent. The `charcoal`, `lime`, and `ink` token names are historical. Use their current values from [`tailwind.config.ts`](apps/web/tailwind.config.ts).

| Role | Token | Current value |
| --- | --- | --- |
| Page background | `charcoal` | `#F5F6FF` |
| Card and sidebar background | `charcoal-800` | `#FFFFFF` |
| Border | `charcoal-700` | `#E8E8FF` |
| Primary accent | `lime` | `#5047EB` |
| Main text | `ink` | `#15151A` |

Shared typography and layout styles live in [`app/globals.css`](apps/web/app/globals.css). Font setup lives in [`app/layout.tsx`](apps/web/app/layout.tsx). The shared mark and wordmark live in [`components/BrandMark.tsx`](apps/web/components/BrandMark.tsx).

Follow the [product brief](PRODUCT.md) for the intended audience, content density, and accessibility priorities. Reuse existing components and tokens when extending the interface.
