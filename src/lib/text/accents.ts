// The accents that the open data leaves out of the names of places.

/** Words that the City's files write without their accent. */
export const ACCENTED: Record<string, string> = {
  angel: "Ángel",
  bolivar: "Bolívar",
  civico: "Cívico",
  constitucion: "Constitución",
  cordoba: "Córdoba",
  cristobal: "Cristóbal",
  diaz: "Díaz",
  echeverria: "Echeverría",
  fatima: "Fátima",
  fernandez: "Fernández",
  gonzalez: "González",
  hernandez: "Hernández",
  inclan: "Inclán",
  jauregui: "Jáuregui",
  jose: "José",
  larrazabal: "Larrazábal",
  linea: "Línea",
  lujan: "Luján",
  maria: "María",
  martin: "Martín",
  mejia: "Mejía",
  nicolas: "Nicolás",
  nuñez: "Núñez",
  ortuzar: "Ortúzar",
  peru: "Perú",
  pueyrredon: "Pueyrredón",
  rio: "Río",
  rios: "Ríos",
  rodriguez: "Rodríguez",
  saenz: "Sáenz",
  tucuman: "Tucumán",
};

/** "Congreso de Tucuman" as "Congreso de Tucumán". The rest of the name stays as it is. */
export function repairAccents(name: string): string {
  return name.replace(/\p{L}+/gu, (word) => ACCENTED[word.toLowerCase()] ?? word);
}
