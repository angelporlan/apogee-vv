import type uPlot from 'uplot'

export const axisFont = '10px "IBM Plex Mono", monospace'
export const axis: uPlot.Axis = {
  stroke: '#95a5ba',
  font: axisFont,
  grid: { stroke: '#263245', width: 1 },
  ticks: { show: false },
  gap: 6,
  size: 42,
  space: 32,
}
export const clockAxis: uPlot.Axis = {
  ...axis,
  size: 24,
  space: 59,
  grid: { stroke: '#222e40', width: 1 },
  gap: 8,
}

export function fitChart(el: HTMLElement, chart: uPlot) {
  const observer = new ResizeObserver(([entry]) => {
    if (!entry) return
    const { width, height } = entry.contentRect
    if (width > 1 && height > 1)
      chart.setSize({ width: Math.floor(width), height: Math.floor(height) })
  })
  observer.observe(el)
  return () => {
    observer.disconnect()
    chart.destroy()
  }
}
