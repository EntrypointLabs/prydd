// Polyfills are their own module so they are in place before the router loads:
// imports are hoisted above statements, so setting a global between two imports
// in this file would run after both.
import "./polyfills";
import "expo-router/entry";
