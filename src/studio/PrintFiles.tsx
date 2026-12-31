/** A print time as the window shows it: "1 h 10 min". Undefined for no time at all. */
export function duration(seconds: number) {
  const minutes = Math.round(seconds / 60)
  if (minutes === 0) return seconds === 0 ? undefined : '1 min'
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  if (hours === 0) return `${rest} min`
  return rest === 0 ? `${hours} h` : `${hours} h ${rest} min`
}

export function filamentWeight(grams: number) {
  return `${grams < 10 ? grams.toFixed(1) : Math.round(grams)} g`
}
