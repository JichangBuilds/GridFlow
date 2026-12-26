export interface ChartThemePalette {
  isDark: boolean
  textPrimary: string
  textSecondary: string
  textMuted: string
  axisLine: string
  splitLine: string
  pieBorder: string
  neutralBar: string
  neutralBarAlt: string
  teamLine: string
  tooltipBg: string
  tooltipBorder: string
  tooltipText: string
  areaBlue: string
}

export function getChartTheme(isDark: boolean): ChartThemePalette {
  if (isDark) {
    return {
      isDark: true,
      textPrimary: '#f1f5f9',
      textSecondary: '#cbd5e1',
      textMuted: '#94a3b8',
      axisLine: 'rgba(148, 163, 184, 0.22)',
      splitLine: 'rgba(148, 163, 184, 0.12)',
      pieBorder: '#131c2e',
      neutralBar: '#475569',
      neutralBarAlt: '#64748b',
      teamLine: '#e2e8f0',
      tooltipBg: '#182338',
      tooltipBorder: 'rgba(148, 163, 184, 0.28)',
      tooltipText: '#f1f5f9',
      areaBlue: 'rgba(96, 165, 250, 0.16)'
    }
  }
  return {
    isDark: false,
    textPrimary: '#151922',
    textSecondary: '#4b5563',
    textMuted: '#94a3b8',
    axisLine: '#e2e8f0',
    splitLine: '#eef2f6',
    pieBorder: '#ffffff',
    neutralBar: '#cbd5e1',
    neutralBarAlt: '#94a3b8',
    teamLine: '#0f172a',
    tooltipBg: '#ffffff',
    tooltipBorder: '#e2e8f0',
    tooltipText: '#1e293b',
    areaBlue: 'rgba(37, 99, 235, 0.08)'
  }
}

export function buildChartTooltipBase(palette: ChartThemePalette) {
  return {
    backgroundColor: palette.tooltipBg,
    borderColor: palette.tooltipBorder,
    borderWidth: 1,
    textStyle: {
      color: palette.tooltipText,
      fontSize: 12
    }
  }
}
