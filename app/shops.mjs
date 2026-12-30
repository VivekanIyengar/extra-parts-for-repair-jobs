// The repair shops that send jobs. Used by the app AND the shop system program,
// so nothing secret belongs here, only the names of the two secrets.
export const SHOPS = [
  {
    id: "cedar-street-auto",
    name: "Cedar Street Auto",
    secretName: "SHOP_SYSTEM_SECRET_CEDAR_STREET_AUTO",
  },
  {
    id: "tin-lantern-garage",
    name: "Tin Lantern Garage",
    secretName: "SHOP_SYSTEM_SECRET_TIN_LANTERN_GARAGE",
  },
];
