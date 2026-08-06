/**
 * 颜色含义和RGB转换工具
 * 为AI提供颜色含义说明，并提供RGB到16进制的转换功能
 */

// 颜色含义定义
export const COLOR_MEANINGS = {
  // 冷色调 - 平静、放松
  calming: {
    name: '平静蓝',
    description: '带来平静和放松的感觉，适合降低焦虑和压力',
    rgb: { r: 100, g: 149, b: 237 }, // Cornflower blue
    hex: '#6495ED',
    scenarios: ['焦虑', '压力大', '失眠', '紧张']
  },

  // 暖色调 - 温暖、舒适
  warm: {
    name: '温暖橙',
    description: '营造温暖舒适的感觉，提升情绪和活力',
    rgb: { r: 255, g: 165, b: 0 }, // Orange
    hex: '#FFA500',
    scenarios: ['情绪低落', '疲劳', '缺乏活力']
  },

  // 自然色 - 平衡、和谐
  nature: {
    name: '自然绿',
    description: '带来平衡和和谐的感���，有助于恢复精力',
    rgb: { r: 60, g: 179, b: 113 }, // Medium sea green
    hex: '#3CB371',
    scenarios: ['注意力分散', '需要专注', '眼睛疲劳']
  },

  // 梦幻色 - 创造、想象
  dreamy: {
    name: '梦幻紫',
    description: '激发创造力和想象力，适合冥想和放松',
    rgb: { r: 147, g: 112, b: 219 }, // Medium purple
    hex: '#9370DB',
    scenarios: ['冥想', '创意工作', '需要灵感']
  },

  // 活力色 - 能量、激励
  energetic: {
    name: '活力红',
    description: '提供能量和激励，增强注意力和警觉性',
    rgb: { r: 255, g: 99, b: 71 }, // Tomato
    hex: '#FF6347',
    scenarios: ['需要激励', '注意力不集中', '精神萎靡']
  },

  // 清新色 - 清爽、清新
  fresh: {
    name: '清新青',
    description: '带来清爽和清新的感觉，提神醒脑',
    rgb: { r: 64, g: 224, b: 208 }, // Turquoise
    hex: '#40E0D0',
    scenarios: ['昏昏欲睡', '需要提神', '下午疲劳']
  },

  // 柔和色 - 温柔、安抚
  soft: {
    name: '柔和粉',
    description: '提供温柔和安抚的感觉，减少急躁情绪',
    rgb: { r: 255, g: 182, b: 193 }, // Light pink
    hex: '#FFB6C1',
    scenarios: ['急躁', '情绪波动', '需要安抚']
  },

  // 深度放松色 - 深度冥想
  deepRelax: {
    name: '深海蓝',
    description: '促进深度放松和冥想，适合深度休息',
    rgb: { r: 25, g: 25, b: 112 }, // Midnight blue
    hex: '#191970',
    scenarios: ['深度冥想', '严重焦虑', '需要深度休息']
  }
};

// 压力水平与颜色推荐映射
export const STRESS_COLOR_MAPPING = {
  low: ['nature', 'fresh', 'calming'], // 低压力：自然、清新、平静
  moderate: ['dreamy', 'soft', 'warm'], // 中等压力：梦幻、柔和、温暖
  high: ['calming', 'deepRelax', 'nature'], // 高压力：平静、深度放松、自然
  severe: ['deepRelax', 'calming', 'soft'] // 严重压力：深度放松、平静、柔和
};

/**
 * RGB转16进制颜色
 * @param r 红色分量 (0-255)
 * @param g 绿色分量 (0-255)
 * @param b 蓝色分量 (0-255)
 * @returns 16进制颜色字符串 (#RRGGBB)
 */
export function rgbToHex(r: number, g: number, b: number): string {
  // 确保值在有效范围内
  r = Math.max(0, Math.min(255, Math.round(r)));
  g = Math.max(0, Math.min(255, Math.round(g)));
  b = Math.max(0, Math.min(255, Math.round(b)));

  // 转换为16进制并补零
  const toHex = (n: number) => {
    const hex = n.toString(16).toUpperCase();
    return hex.length === 1 ? '0' + hex : hex;
  };

  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

/**
 * 根据压力水平和场景推荐颜色
 * @param stressScore 压力分数 (0-100)
 * @param scenario 当前场景/症状
 * @returns 推荐的颜色信息
 */
export function recommendColor(stressScore: number, scenario?: string): typeof COLOR_MEANINGS.calming {
  let stressLevel: keyof typeof STRESS_COLOR_MAPPING;

  if (stressScore < 30) stressLevel = 'low';
  else if (stressScore < 60) stressLevel = 'moderate';
  else if (stressScore < 80) stressLevel = 'high';
  else stressLevel = 'severe';

  const recommendedTypes = STRESS_COLOR_MAPPING[stressLevel];

  // 如果有特定场景，优先考虑匹配的颜色
  if (scenario) {
    for (const colorType of recommendedTypes) {
      const color = COLOR_MEANINGS[colorType as keyof typeof COLOR_MEANINGS];
      if (color.scenarios.includes(scenario)) {
        return color;
      }
    }
  }

  // 否则返回第一个推荐颜色
  return COLOR_MEANINGS[recommendedTypes[0] as keyof typeof COLOR_MEANINGS];
}

/**
 * 生成颜色提示词，为AI提供颜色选择指导
 * @returns 颜色选择指导字符串
 */
export function generateColorPrompt(): string {
  return `
## 🎨 智能颜色选择系统

请根据用户的心理状态和压力水平，选择或调整最合适的颜色。你有以下几种方式指定颜色：

### 方式1：从预定义颜色中选择

${Object.entries(COLOR_MEANINGS).map(([key, color]) => `
**${color.name}** - RGB(${color.rgb.r}, ${color.rgb.g}, ${color.rgb.b})
- 心理效果: ${color.description}
- 适用情况: ${color.scenarios.join('、')}
`).join('\n')}

### 方式2：自由创建RGB颜色
你可以直接指定RGB值：rgb(r, g, b)，其中r,g,b都是0-255的整数

**基础颜色RGB参考：**
- 红色系: rgb(255, 0, 0) 到 rgb(255, 100, 100)
- 蓝色系: rgb(0, 0, 255) 到 rgb(100, 149, 237) (平静蓝)
- 绿色系: rgb(0, 255, 0) 到 rgb(60, 179, 113) (自然绿)
- 紫色系: rgb(128, 0, 128) 到 rgb(147, 112, 219) (梦幻紫)
- 橙色系: rgb(255, 165, 0) 到 rgb(255, 140, 90)
- 青色系: rgb(0, 255, 255) 到 rgb(64, 224, 208) (清新青)

### 方式3：理解用户的颜色调整请求

当用户说"再蓝一点"、"更亮一些"、"更柔和"等时，你可以：

**调整色相（颜色倾向）：**
- "更蓝/红/绿/紫" → 向该颜色方向调整RGB值
- "更暖" → 增加红色和橙色分量 (r++, g++)
- "更冷" → 增加蓝色和青色分量 (b++)

**调整亮度：**
- "更亮/更明亮" → 整体提高RGB值 (保持比例)
- "更暗/更深沉" → 整体降低RGB值 (保持比例)

**调整饱和度：**
- "更鲜艳/更饱和" → 增强主色调，减少其他色调
- "更柔和/更淡" → 降低主色调，增加白色分量

### 硬件要求提醒
⚠️ **重要**: LED显示会"冲淡"颜色，请务必使用：
- **高饱和度**的颜色（深色、鲜艳色）
- **避免**过浅、过淡的颜色
- 即使是"柔和"策略，也要使用深色调而非淡色调

### 压力水平指导
- **低压力(0-30)**: 自然绿、清新青、平静蓝
- **中等压力(30-60)**: 梦幻紫、柔和粉、温暖橙
- **高压力(60-80)**: 平静蓝、深海蓝、自然绿
- **严重压力(80-100)**: 深海蓝、平静蓝、柔和粉

### 输出格式
在你的回复中，直接输出16进制颜色代码，如: "#6495ED"

### ⚠️ 重要：尊重用户偏好
在选择颜色时，请优先考虑：
1. **用户设置的安抚色系偏好**（Soothing palette）
2. **用户的历史颜色偏好**（AI learned preferences）
3. **用户的具体反馈和要求**

如果用户的偏好与基于压力水平的建议有冲突，请平衡两者，或选择更接近用户偏好的颜色调整方案。
`;
}

/**
 * 解析AI输出的颜色字符串
 * @param colorInput AI输出的颜色字符串
 * @returns 16进制颜色字符串
 */
export function parseColorInput(colorInput: string): string {
  const input = colorInput.trim();

  // 如果已经是16进制格式
  if (input.startsWith('#')) {
    return input.toUpperCase();
  }

  // 如果是RGB格式
  const rgbMatch = input.match(/rgb\((\d+),\s*(\d+),\s*(\d+)\)/i);
  if (rgbMatch) {
    const [, r, g, b] = rgbMatch.map(Number);
    return rgbToHex(r, g, b);
  }

  // 如果是颜色名称
  const colorName = input.toLowerCase();
  for (const [key, color] of Object.entries(COLOR_MEANINGS)) {
    if (color.name.includes(colorName) || key.includes(colorName)) {
      return color.hex;
    }
  }

  // 默认返回平静蓝
  return COLOR_MEANINGS.calming.hex;
}

/**
 * 创建颜色渐变
 * @param startColor 起始颜色
 * @param endColor 结束颜色
 * @param steps 渐变步数
 * @returns 渐变颜色数组
 */
export function createColorGradient(startColor: string, endColor: string, steps: number = 5): string[] {
  const startHex = startColor.startsWith('#') ? startColor.slice(1) : startColor;
  const endHex = endColor.startsWith('#') ? endColor.slice(1) : endColor;

  const startR = parseInt(startHex.substring(0, 2), 16);
  const startG = parseInt(startHex.substring(2, 4), 16);
  const startB = parseInt(startHex.substring(4, 6), 16);

  const endR = parseInt(endHex.substring(0, 2), 16);
  const endG = parseInt(endHex.substring(2, 4), 16);
  const endB = parseInt(endHex.substring(4, 6), 16);

  const gradient = [];

  for (let i = 0; i < steps; i++) {
    const ratio = i / (steps - 1);
    const r = Math.round(startR + (endR - startR) * ratio);
    const g = Math.round(startG + (endG - startG) * ratio);
    const b = Math.round(startB + (endB - startB) * ratio);
    gradient.push(rgbToHex(r, g, b));
  }

  return gradient;
}
